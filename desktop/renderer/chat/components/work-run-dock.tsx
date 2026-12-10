import { useId, useLayoutEffect, useRef, useState } from 'react';
import { animate } from 'motion/mini';
import { agvExecutor } from '../../../shared/work-executor';
import { workCompletion, workStages } from '../../../shared/work';
import type { WorkSceneProgress, WorkSplitView, WorkTaskOverview } from '../../../shared/work-split';
import { WorkStageMark } from '../../shared/components/work-stage-mark';
import { Icon } from '../../shared/icons/icon';
import { markdownText } from '../../shared/components/markdown';
import { cleanContent } from '../../shared/lib/clean-content';
import type { WorkProgressRow } from '../models/work-progress';
import styles from './work-run-dock.module.scss';

const focusOrder = { blocked: 6, review: 5, in_progress: 4, todo: 3, backlog: 2, done: 1, cancelled: 0 } as const;
const executorNames: Record<string, string> = { being: 'Being', internal: '内置 Subagent', codex: 'Codex', deepseek: 'DeepSeek', [agvExecutor.id]: agvExecutor.name };

type Group = 'attention' | 'active' | 'results' | 'other';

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
  const running = task.stage === 'in_progress' && !!task.execution?.runId && !['queued', 'unknown'].includes(task.execution.status || '');
  const group: Group = question || task.decision || review || failed || task.stage === 'blocked' ? 'attention'
    : running ? 'active' : delivered || task.stage === 'done' ? 'results' : 'other';
  const label = question ? '待你答复' : failed ? '执行失败' : goal ? (task.stage === 'done' ? '已结项' : '已创建')
    : task.waitingFor ? '等待前置' : task.execution?.status === 'queued' ? '已排队' : task.stage === 'in_progress' && !running ? '运行未确认' : workStages[task.stage];
  const summary = question?.prompt || task.decision || (failed && task.result?.summary) || task.waitingFor ||
    (task.stage === 'review' && !review ? '暂无可审核交付' : undefined);
  return { task, group, label, summary, question, failed, review, delivered, running, goal };
}

const collapsedTaskCount = 3;

export function WorkRunDock({ contextId, messageId, stepIds, record, cardKey, progress, activityRows, unavailable, refresh, open, intervene, discuss }: {
  activityRows: WorkProgressRow[]; unavailable?: boolean; refresh: () => void; discuss: (title: string, id: string) => void;
  contextId: string; messageId?: string; stepIds?: string[]; record?: WorkSplitView; cardKey: string; progress: WorkSceneProgress; open: (id: string) => void; intervene: (id: string) => void;
}) {
  const storageKey = 'beings:closed-work-card:' + cardKey;
  const [closed, setClosed] = useState(() => localStorage.getItem(storageKey) === '1');
  const dock = useRef<HTMLElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [openGroups, setOpenGroups] = useState<Map<string, Group>>();
  const linked = new Set(record ? record.targets.map(row => row.id) : [contextId]);
  const goal = progress.targets.find(row => linked.has(row.id) && row.id.startsWith('goal_'));
  const targets = progress.targets.filter(row => linked.has(row.id) || !!goal && (row.goalId === goal.id || row.goalIds?.includes(goal.id)));
  const activeTasks = activityRows.flatMap(row => row.task ? [row.task] : []);
  const independent = activityRows.filter(row => !row.task);
  const steps = (activeTasks.length ? activeTasks : targets).filter(row => row.id.startsWith('work_') && (!stepIds || stepIds.includes(row.id)));
  const pendingSteps = steps.some(row => row.stage !== 'done' && row.stage !== 'cancelled');
  const task = goal?.stage === 'done' && !pendingSteps ? goal : steps.reduce<typeof goal>((current, next) => {
    const pendingAnswer = next.questions?.some(q => q.status === 'open') && !['done', 'cancelled'].includes(next.stage);
    const currentAnswer = current?.questions?.some(q => q.status === 'open') && !['done', 'cancelled'].includes(current.stage);
    if (current && !!pendingAnswer !== !!currentAnswer) return pendingAnswer ? next : current;
    if (current && focusOrder[current.stage] !== focusOrder[next.stage]) return focusOrder[next.stage] > focusOrder[current.stage] ? next : current;
    const at = Math.max(next.history?.at(-1)?.at || 0, next.result?.at || 0);
    const last = Math.max(current?.history?.at(-1)?.at || 0, current?.result?.at || 0);
    return !current || at > last ? next : current;
  }, undefined) || goal;
  const ongoing = pendingSteps || goal?.stage === 'in_progress';
  const rows = steps.length ? steps.map(taskRow) : task ? [taskRow(task)] : [];
  useLayoutEffect(() => {
    if (!openGroups) return;
    const added = rows.filter(row => !openGroups.has(row.task.id));
    if (added.length) setOpenGroups(new Map([...openGroups, ...added.map(row => [row.task.id, row.group] as const)]));
  }, [openGroups, rows]);
  const followed = useRef(false);
  useLayoutEffect(() => { if (ongoing) followed.current = true; }, [ongoing]);
  const run = task?.stage === 'in_progress' ? task.execution?.runId : undefined;
  const previousRun = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!run || previousRun.current === run) return;
    previousRun.current = run;
    if (closed || !task || !dock.current) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dest = dock.current.getBoundingClientRect();
    const links = document.querySelectorAll('#messages .message.being [data-work-task="' + CSS.escape(task.id) + '"]');
    const confirmation = record && Array.from(document.querySelectorAll<HTMLElement>('#messages [data-work-confirmation]')).reverse()
      .find(el => el.dataset.workPlanTitle === record.title);
    const anchors = Array.from(links).reverse();
    if (confirmation) anchors.push(confirmation);
    const request = messageId && document.querySelector('#messages [data-message-id="' + CSS.escape(messageId) + '"] .message-bubble-body');
    if (request) anchors.push(request);
    const origin = anchors.map(el => el.getBoundingClientRect()).find(rect => rect.width && rect.height && rect.top >= 0 && rect.bottom <= innerHeight);
    const dx = origin ? origin.x + origin.width / 2 - dest.x - dest.width / 2 : 0;
    const dy = origin ? origin.y + origin.height / 2 - dest.y - dest.height / 2 : 8;
    const animation = animate(dock.current, {
      transform: [`translate(${dx}px, ${dy}px) scale(${origin ? 0.7 : 0.98})`, 'translate(0, 0) scale(1)'],
      opacity: [0.45, 1],
    }, { duration: origin ? 0.38 : 0.16, ease: [0.2, 0.8, 0.2, 1] });
    return () => animation.cancel();
  }, [closed, task?.id, run, record?.title]);
  // A confirmed round still belongs to this conversation when its last review finishes offscreen.
  if (closed || (!task && !independent.length) || (!ongoing && !followed.current && !stepIds?.length && !activityRows.length)) return null;
  // Independent sessions share the same popover and are opened in the execution view.
  if (!task) return <aside ref={dock} className={styles.dock} aria-label="正在跟进的任务">
    <button className={styles.trigger} data-sessions type="button" popoverTarget={panelId} aria-haspopup="dialog" aria-label="任务进度，执行会话">
      <Icon name="rail-work" width="16" height="16" /><span className={styles.title}>执行会话</span>
      <Icon name="chat-chevron-down" width="12" height="12" />
    </button>
    <div id={panelId} popover="auto" role="dialog" aria-label="任务进度详情" className={styles.panel}>
      <header><strong className={styles.heading}>执行会话</strong></header>
      {unavailable && <p className={styles.syncStatus} role="status">显示上次确认的进度 <button type="button" onClick={refresh}>重新核对</button></p>}
      <div className={styles.contents}><section aria-label="独立执行会话">
        {independent.map(row => <div key={row.id} className={styles.row}>
          <button className={styles.task} type="button" onClick={() => open(row.id)}>{row.title}</button>
          <span className={styles.status}>{row.status}</span>
        </div>)}
      </section></div>
    </div>
  </aside>;
  const focus = taskRow(task);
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
  const groupOf = (row: ReturnType<typeof taskRow>) => {
    const previous = openGroups?.get(row.task.id);
    return row.group === 'attention' || previous === 'attention' ? row.group : previous ?? row.group;
  };
  const attentionRows = rows.filter(row => groupOf(row) === 'attention');
  const deliveries = rows.filter(row => groupOf(row) === 'results' && row.delivered);
  const ordinary = [
    ...rows.filter(row => groupOf(row) === 'active'),
    ...rows.filter(row => groupOf(row) === 'other'),
    ...rows.filter(row => groupOf(row) === 'results' && !row.delivered),
  ];
  const groups = [
    { key: 'attention', label: '需要你处理', rows: attentionRows },
    { key: 'results', label: '已有结果', rows: deliveries },
    { key: 'other', label: attentionRows.length || deliveries.length ? '其他任务' : '任务', rows: ordinary },
  ];
  const scope = goal || task;
  const statusIcon = focus.question ? 'lucide-message-circle-question-mark' : focus.failed || task.stage === 'blocked' ? 'chat-error'
    : focus.review ? 'chat-file' : focus.goal ? 'rail-goal' : undefined;
  const navigate = (id: string, action: (id: string) => void) => {
    panel.current?.hidePopover();
    action(id);
  };
  return <aside ref={dock} className={styles.dock} aria-label="正在跟进的任务">
    <button className={styles.trigger} type="button" popoverTarget={panelId} aria-controls={panelId} aria-haspopup="dialog"
      aria-expanded={expanded} aria-label={'任务进度，' + title + '，' + compact} title={title}>
      <Icon name={goal ? 'rail-goal' : 'rail-work'} width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <span className={styles.title}>{title}</span>
      <span className={styles.triggerStatus} data-stage={displayStage} data-question={!!focus.question || undefined}
        aria-live={expanded ? 'off' : 'polite'} aria-atomic="true">
        {statusIcon ? <Icon name={statusIcon} width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" />
          : <WorkStageMark stage={task.stage} />}
        <span>{compact}</span>
      </span>
      <Icon name="chat-chevron-down" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </button>
    <div id={panelId} ref={panel} popover="auto" role="dialog" aria-label="任务进度详情" className={styles.panel}
      onToggle={event => {
        if (event.target !== event.currentTarget) return;
        const visible = event.newState === 'open';
        setExpanded(visible);
        if (!visible) setShowAll(false);
        setOpenGroups(visible ? new Map(rows.map(row => [row.task.id, row.group])) : undefined);
      }}>
      <header>
        <button className={styles.identity} type="button" title={title} onClick={() => navigate(scope.id, open)}>
          <Icon name={goal ? 'rail-goal' : 'rail-work'} width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <strong className={styles.heading}>{title}</strong>
          <Icon name="chat-external-link" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </button>
        {goal && <button className={styles.iconButton} type="button" aria-label="补充目标" title="补充目标"
          onClick={() => navigate(goal.id, intervene)}><Icon name="chat-external-link" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" /></button>}
        <button className={styles.iconButton} type="button" aria-label="隐藏本次进度" title="隐藏本次进度" onClick={() => {
          panel.current?.hidePopover(); setClosed(true); localStorage.setItem(storageKey, '1');
        }}><Icon name="chat-close" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" /></button>
      </header>
      {unavailable && <p className={styles.syncStatus} role="status">显示上次确认的进度 <button type="button" onClick={refresh}>重新核对</button></p>}
      {steps.length > 1 && <div className={styles.progress}>
        <div><span>任务进度</span><span>{completion.label}</span></div>
        {completion.denominator > 0 && <progress aria-label={completion.label} max={completion.denominator} value={completion.completed} />}
      </div>}
      <div className={styles.contents}>
        {independent.length > 0 && <section aria-label="独立执行会话">
          <h3>独立执行会话</h3>
          {independent.map(row => <div key={row.id} className={styles.row}>
            <button className={styles.task} type="button" onClick={() => navigate(row.id, open)}>{row.title}</button>
            <span className={styles.status}>{row.status}</span>
          </div>)}
        </section>}
        {groups.map(({ key, label, rows: group }) => {
          if (!group.length) return null;
          const collapsible = key === 'other' && group.length > collapsedTaskCount;
          const visible = collapsible && !showAll ? group.slice(0, collapsedTaskCount) : group;
          return <section key={key} aria-label={label} data-attention={key === 'attention' || undefined}>
            {(rows.length > 1 || key === 'attention') && <h3>{label}{rows.length > 1 && <small>{group.length}</small>}</h3>}
            {visible.map(row => {
              const { task: entry, question, failed, review, delivered } = row;
              const action = question ? '答复问题' : review ? '审核交付' : delivered ? '查看交付' : '处理任务';
              const kind = question ? 'lucide-message-circle-question-mark' : failed || entry.stage === 'blocked' ? 'chat-error'
                : review || delivered ? 'chat-file' : row.goal ? 'rail-goal' : undefined;
              const stage = failed || entry.stage === 'blocked' ? 'blocked' : review ? 'review' : entry.stage === 'done' ? 'done' : undefined;
              const reviewer = entry.execution?.reviewer;
              const attentionRow = key === 'attention';
              const result = entry.result;
              const explanation = row.summary || (review && result && (result.files[0]?.name || markdownText(cleanContent(result.summary))));
              const hasHistory = !!(entry.history?.length || entry.executor || reviewer || entry.execution?.branch || (review && result));
              const historyLabel = entry.history?.length ? '状态记录' : '执行详情';
              return <article key={entry.id} className={styles.taskEntry} data-task-id={entry.id} data-history={hasHistory || undefined}>
                <div className={styles.row} data-summary={!!explanation || undefined}>
                  {kind ? <Icon name={kind} width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" data-tone={question ? 'question' : stage} />
                    : <WorkStageMark stage={entry.stage} />}
                  <button className={styles.task} type="button" title={entry.title} aria-label={`在事项中打开「${entry.title}」`}
                    onClick={() => navigate(entry.id, open)}><strong>{entry.title}</strong></button>
                  <span className={styles.status} role="status" aria-live="off" data-tone={question ? 'question' : stage}>{row.label}</span>
                  {!row.goal && <button className={attentionRow ? styles.attentionAction : styles.iconButton} type="button" title={action} aria-label={action} onClick={() => navigate(entry.id, intervene)}>
                    {attentionRow ? action : <Icon name={question ? 'lucide-message-circle-question-mark' : delivered ? 'chat-file' : 'chat-chevron-right'} width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" />}
                  </button>}
                  {explanation && <small className={styles.explanation} title={explanation}>{explanation}</small>}
                </div>
                {hasHistory && <details className={styles.history}>
                  <summary title={historyLabel} aria-label={historyLabel + ' · ' + entry.title}>
                    <Icon name="chat-clock" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" />
                  </summary>
                  {(entry.executor || reviewer) && <p>{entry.executor ? `执行 · ${executorNames[entry.executor] || entry.executor}` : ''}
                    {reviewer ? ` 审核 · ${executorNames[reviewer] || reviewer}` : ''}
                    {entry.execution?.reviewing && (reviewer === 'being' ? ' · 已送交 Being' : ' · 审核执行中')}</p>}
                  {entry.execution?.branch && <p title={entry.execution.branch}>分支 · {entry.execution.branch}</p>}
                  {review && result && <p><time dateTime={new Date(result.at).toISOString()}>{new Date(result.at).toLocaleString()}</time>
                    {entry.deliveryPlanVersion ? ` · 要求 v${entry.deliveryPlanVersion}` : ' · 交付'}</p>}
                  {!!entry.history?.length && <ol>{entry.history.slice().reverse().map((event, i) => <li key={i}>
                    <time dateTime={new Date(event.at).toISOString()}>{new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                    {workStages[event.from]} → {workStages[event.to]}
                  </li>)}</ol>}
                </details>}
              </article>;
            })}
            {collapsible && <button type="button" className={styles.showAll} aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
              {showAll ? '收起' : '其余 ' + (group.length - collapsedTaskCount) + ' 项任务'}
              <Icon name="chat-chevron-down" width="12" height="12" />
            </button>}
          </section>;
        })}
      </div>
      <footer className={styles.footer}>
        <button type="button" onClick={() => navigate(scope.id, open)}>在事项中打开
          <Icon name="chat-external-link" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </button>
        <button type="button" onClick={() => navigate(scope.id, id => discuss(scope.title, id))}>继续讨论</button>
      </footer>
    </div>
  </aside>;
}
