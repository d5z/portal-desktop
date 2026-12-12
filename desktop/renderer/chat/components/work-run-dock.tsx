import { useId, useLayoutEffect, useRef, useState, type ToggleEvent } from 'react';
import { animate } from 'motion/mini';
import { workQueueNotice, workCompletion, workStages, type WorkStage } from '../../../shared/work/domain';
import { workSessionStages } from '../../../shared/work/view';
import type { WorkSceneProgress, WorkSplitView, WorkTaskOverview } from '../../../shared/work/split';
import { WorkStageMark } from '../../shared/components/work-stage-mark';
import { Icon, type IconName } from '../../shared/icons/icon';
import { markdownText } from '../../shared/components/markdown';
import { cleanContent } from '../../shared/lib/clean-content';
import { runLabels, type WorkProgressRow } from '../models/work-progress';
import styles from './work-run-dock.module.scss';

const focusOrder = { blocked: 6, review: 5, in_progress: 4, todo: 3, backlog: 2, done: 1, cancelled: 0 } as const;
const rowOrder = { attention: 0, running: 1, waiting: 2, done: 3, cancelled: 4 } as const;
type Phase = keyof typeof rowOrder;
type DockRow = {
  id: string; title: string; status: string; phase: Phase; detail?: string; icon?: IconName; stage?: WorkStage;
  session?: boolean; action?: string;
};

function openQuestion(task: WorkTaskOverview) {
  return task.stage !== 'done' && task.stage !== 'cancelled' ? task.questions?.find(q => q.status === 'open') : undefined;
}

function taskRow(task: WorkTaskOverview, activity?: WorkProgressRow): DockRow {
  const { id, title, stage } = task;
  if (id.startsWith('goal_')) return { id, title, phase: stage === 'done' ? 'done' : 'waiting',
    status: stage === 'done' ? '已结项' : '已创建', icon: 'rail-goal' };
  if (stage === 'done' || stage === 'cancelled') return { id, title, phase: stage, stage, status: workStages[stage],
    action: stage === 'done' && task.result?.status === 'done' ? '查看交付' : '处理任务' };

  if (task.dispatch === 'queued') return { id, title, phase: 'waiting', stage, status: runLabels.queued, detail: workQueueNotice, action: '查看任务' };
  const question = openQuestion(task);
  const runStatus = activity?.runStatus ?? task.execution?.status;
  const resultStatus = stage === 'blocked' ? task.result?.status : undefined;
  const outcome = resultStatus && workSessionStages[resultStatus] === 'blocked' ? resultStatus : runStatus;
  const failed = task.dispatch === 'failed' || !!outcome && workSessionStages[outcome] === 'blocked';
  const review = stage === 'review' && task.result?.status === 'done';
  const attention = question || task.decision || review || failed || stage === 'blocked' || activity?.signal === 'attention';
  const running = stage === 'in_progress' && runStatus === 'running';
  const status = question ? '待答复' : failed ? outcome && workSessionStages[outcome] === 'blocked' ? runLabels[outcome] : '执行失败' : stage === 'blocked' ? workStages.blocked
    : stage === 'review' ? workStages.review : task.decision ? '待判断' : task.waitingFor ? '等待前置'
    : runStatus === 'queued' ? '已排队' : running ? workStages.in_progress
    : task.dispatch === 'pending' ? workStages.todo : task.dispatch === 'starting' ? '正在启动'
    : stage === 'in_progress' || task.dispatch === 'unconfirmed'
      ? activity?.status || (runStatus && runStatus !== 'unknown' ? runLabels[runStatus] : '状态待核对') : workStages[stage];
  const failureDetail = failed && task.result && workSessionStages[task.result.status] === 'blocked'
    ? markdownText(cleanContent(task.result.summary)).trim() : '';
  return { id, title, status, phase: attention ? 'attention' : running ? 'running' : 'waiting',
    stage: failed ? 'blocked' : stage,
    icon: question ? 'lucide-message-circle-question-mark' : failed || stage === 'blocked' ? 'chat-error' : review ? 'chat-file' : undefined,
    detail: question?.prompt || task.decision || failureDetail ||
      (stage === 'review' && !review ? '暂无可审核交付' : undefined),
    action: question ? '答复问题' : review ? '审核交付' : '处理任务',
  };
}

export function WorkRunDock({ contextId, messageId, stepIds, record, cardKey, progress, activityRows, unavailable, refresh, open, intervene, discuss }: {
  activityRows: WorkProgressRow[]; unavailable?: boolean; refresh: () => void; discuss: (title: string, id: string) => void;
  contextId: string; messageId?: string; stepIds?: string[]; record?: WorkSplitView; cardKey: string; progress: WorkSceneProgress; open: (id: string) => void; intervene: (id: string) => void;
}) {
  const closeKey = 'beings:closed-work-card:' + cardKey;
  const [closedEntries, setClosedEntries] = useState(() => new Set<string>([
    ...(localStorage.getItem(closeKey)?.split('\n') || []),
    ...JSON.parse(sessionStorage.getItem('beings:dismissed-work-card:' + cardKey) || '[]'),
  ]));
  const dock = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const secondaryActions = useRef<HTMLDetailsElement>(null);
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const linked = new Set(record ? record.targets.map(row => row.id) : [contextId]);
  const goal = progress.targets.find(row => linked.has(row.id) && row.id.startsWith('goal_'));
  const targets = progress.targets.filter(row => linked.has(row.id) || !!goal && (row.goalId === goal.id || row.goalIds?.includes(goal.id)));
  const activeTasks = activityRows.flatMap(row => row.task ? [row.task] : []);
  const independent = activityRows.filter(row => !row.task);
  const steps = (activeTasks.length ? activeTasks : targets).filter(row => row.id.startsWith('work_') && (!stepIds || stepIds.includes(row.id)));
  const pendingSteps = steps.some(row => row.stage !== 'done' && row.stage !== 'cancelled');
  const task = goal?.stage === 'done' && !pendingSteps ? goal : steps.reduce<typeof goal>((current, next) => {
    const pendingAnswer = openQuestion(next);
    const currentAnswer = current && openQuestion(current);
    if (current && !!pendingAnswer !== !!currentAnswer) return pendingAnswer ? next : current;
    if (current && focusOrder[current.stage] !== focusOrder[next.stage]) return focusOrder[next.stage] > focusOrder[current.stage] ? next : current;
    const at = Math.max(next.history?.at(-1)?.at || 0, next.result?.at || 0);
    const last = Math.max(current?.history?.at(-1)?.at || 0, current?.result?.at || 0);
    return !current || at > last ? next : current;
  }, undefined) || goal;
  const activityById = new Map(activityRows.map(row => [row.id, row]));
  const taskRows = (steps.length ? steps : task ? [task] : []).map(entry => taskRow(entry, activityById.get(entry.id)));
  const entryIds = [...taskRows.map(row => row.id), ...independent.map(row => row.id)];
  const finished = taskRows.every(row => row.phase === 'done' || row.phase === 'cancelled') &&
    independent.every(row => row.signal === 'finished');
  const hidden = finished || closedEntries.has('1') || entryIds.every(id => closedEntries.has(id));
  const run = task?.stage === 'in_progress' ? task.execution?.runId : undefined;
  const previousRun = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!run || previousRun.current === run) return;
    previousRun.current = run;
    if (hidden || !task || !dock.current) return;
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
      transform: ['translate(' + dx + 'px, ' + dy + 'px) scale(' + (origin ? 0.7 : 0.98) + ')', 'translate(0, 0) scale(1)'],
      opacity: [0.45, 1],
    }, { duration: origin ? 0.38 : 0.16, ease: [0.2, 0.8, 0.2, 1] });
    return () => animation.cancel();
  }, [hidden, task?.id, run, record?.title]);
  useLayoutEffect(() => { if (hidden) setExpanded(false); }, [hidden]);
  if (hidden) return null;

  const completion = workCompletion(steps);
  const taskAttention = taskRows.filter(row => row.phase === 'attention' && row.id.startsWith('work_'));
  const taskRunning = taskRows.filter(row => row.phase === 'running');
  const taskWaiting = taskRows.filter(row => row.phase === 'waiting' && row.id.startsWith('work_'));
  const sessionAttention = independent.some(row => row.signal === 'attention');
  const sessionRunning = independent.some(row => row.runStatus === 'running');
  const sessionQueued = independent.some(row => row.runStatus === 'queued');
  const headline: { text: string; icon?: IconName; stage?: WorkStage; attention?: boolean } =
    taskAttention.length ? { text: taskAttention.length + ' 项需要你', icon: 'chat-error',
      stage: taskAttention.find(row => row.stage === 'blocked')?.stage ?? taskAttention[0].stage, attention: true }
    : sessionAttention ? { text: '会话执行异常', icon: 'terminal', attention: true }
    : taskRunning.length ? { text: taskRunning.length + ' 项进行中', stage: 'in_progress' }
    : sessionRunning ? { text: '会话进行中', icon: 'terminal' }
    : taskWaiting.length ? { text: taskWaiting.length + (taskWaiting.every(row => row.stage === 'todo' || row.stage === 'backlog') ? ' 项待办' : ' 项未完成'), stage: 'todo' }
    : sessionQueued ? { text: '会话已排队', icon: 'terminal' }
    : independent.length ? { text: '会话状态待核对', icon: 'terminal' }
    : completion.completed ? { text: completion.completed + ' 项已完成', icon: 'chat-check' }
    : { text: '目标已创建', icon: 'rail-goal' };
  const rows = [...taskRows, ...independent.map((row): DockRow => ({
    id: row.id, title: row.title, status: row.status, icon: 'terminal', session: true,
    phase: row.signal === 'attention' ? 'attention' : row.runStatus === 'running' ? 'running' : row.signal === 'finished' ? 'done' : 'waiting',
    detail: row.signal === 'attention' ? row.detail : undefined,
  }))].sort((a, b) => rowOrder[a.phase] - rowOrder[b.phase]);
  const attentionRows = rows.filter(row => row.phase === 'attention');
  const ordinary = rows.filter(row => row.phase !== 'attention');
  const scope = goal || task;
  const openScope = scope?.id || (ordinary[0] ?? attentionRows[0])?.id;
  const handlePanelToggle = (event: ToggleEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const visible = event.newState === 'open';
    setExpanded(visible);
    if (!visible && secondaryActions.current) secondaryActions.current.open = false;
  };
  const closePanel = () => {
    panel.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  };
  const hideProgress = () => {
    const dismissed = new Set([...closedEntries, ...entryIds]);
    localStorage.setItem(closeKey, [...dismissed].join('\n'));
    panel.current?.hidePopover();
    setClosedEntries(dismissed);
    document.getElementById('messages')?.focus({ preventScroll: true });
  };
  const navigate = (id: string, action: (id: string) => void) => {
    panel.current?.hidePopover();
    action(id);
  };
  const renderRow = (row: DockRow) => <article key={row.id} className={styles.row}
    data-phase={row.phase} data-task-id={row.session ? undefined : row.id} data-session={row.session || undefined}>
    <span className={styles.mark} aria-hidden="true">
      {row.icon ? <Icon name={row.icon} width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" />
        : row.phase === 'done' ? <Icon name="chat-check" width="14" height="14" /> : row.stage && <WorkStageMark stage={row.stage} />}
    </span>
    <button className={styles.task} type="button" title={row.title} aria-label={row.session ? row.title : '在事项中打开「' + row.title + '」'}
      onClick={() => navigate(row.id, open)}>
      <span className={styles.title}>{row.title}</span>
      {row.detail && <small className={styles.explanation} title={row.detail}>{row.detail}</small>}
    </button>
    <span className={row.phase === 'done' ? styles.srOnly : styles.status} role="status" aria-live="off">{row.status}</span>
    {row.action && <button className={styles.rowAction} type="button" title={row.action} aria-label={row.action}
      onClick={() => navigate(row.id, intervene)}><Icon name={row.action === '查看交付' ? 'chat-file' : 'chat-chevron-right'} width="14" height="14" /></button>}
  </article>;

  return <aside ref={dock} className={styles.dock} aria-label="正在跟进的任务">
    <button ref={trigger} className={styles.trigger} type="button" popoverTarget={panelId} aria-controls={panelId} aria-haspopup="dialog"
      aria-expanded={expanded} aria-label={'任务进度，' + headline.text}>
      <span className={styles.headlineMark} aria-hidden="true" data-attention={headline.attention || undefined}>
        {headline.icon ? <Icon name={headline.icon} width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" />
          : headline.stage && <WorkStageMark stage={headline.stage} />}
      </span>
      <span data-stage={headline.stage} aria-live={expanded ? 'off' : 'polite'} aria-atomic="true">{headline.text}</span>
      <Icon name="chat-chevron-down" width="12" height="12" />
    </button>
    <div id={panelId} ref={panel} popover="auto" role="dialog" aria-label="任务进度详情" className={styles.panel} onToggle={handlePanelToggle}>
      <header>
        <strong>任务进展</strong>
        {completion.total > 1 && completion.denominator > 0 &&
          <span className={styles.completion} title={completion.label}>{completion.completed}/{completion.denominator} 已完成</span>}
        <button className={styles.iconButton} type="button" aria-label="关闭浮窗" title="关闭浮窗" onClick={closePanel}>
          <Icon name="chat-close" width="14" height="14" />
        </button>
      </header>
      {unavailable && <p className={styles.syncStatus} role="status">显示上次确认的进度 <button type="button" onClick={refresh}>重新核对</button></p>}
      <div className={styles.contents}>
        {!!attentionRows.length && <section aria-label="需要你处理">
          <h3>需要你 · {attentionRows.length}</h3>
          {attentionRows.map(renderRow)}
        </section>}
        {!!ordinary.length && <section aria-label="任务">
          <h3>任务</h3>
          {ordinary.map(renderRow)}
        </section>}
      </div>
      <footer className={styles.footer}>
        {openScope && <button className={styles.openWork} type="button" onClick={() => navigate(openScope, open)}>
          在事项中打开 <Icon name="chat-external-link" width="12" height="12" />
        </button>}
        <details className={styles.secondary} ref={secondaryActions}>
          <summary className={styles.iconButton} aria-label="更多操作" title="更多操作"><Icon name="chat-more" width="16" height="16" /></summary>
          <div>
            {scope && <button type="button" onClick={() => navigate(scope.id, id => discuss(scope.title, id))}>继续讨论</button>}
            {goal && <button type="button" onClick={() => navigate(goal.id, intervene)}>补充目标</button>}
            <button type="button" onClick={hideProgress}>隐藏本次进度</button>
          </div>
        </details>
      </footer>
    </div>
  </aside>;
}
