import { useId, useLayoutEffect, useRef, useState } from 'react';
import { animate } from 'motion/mini';
import { WorkStateText } from '../../shared/components/work-state-text';
import { workCompletion, workStages } from '../../../shared/work';
import { agvExecutor } from '../../../shared/work-executor';
import type { WorkSceneProgress, WorkSplitView } from '../../../shared/work-split';
import { Icon } from '../../shared/icons/icon';
import styles from './work-run-dock.module.scss';

const focusOrder = { blocked: 6, review: 5, in_progress: 4, todo: 3, backlog: 2, done: 1, cancelled: 0 } as const;
const executorNames: Record<string, string> = { being: 'Being', internal: '内置 Subagent', codex: 'Codex', deepseek: 'DeepSeek', [agvExecutor.id]: agvExecutor.name };

export function WorkRunDock({ contextId, messageId, stepIds, record, cardKey, progress, open, intervene }: {
  contextId: string; messageId?: string; stepIds?: string[]; record?: WorkSplitView; cardKey: string; progress: WorkSceneProgress; open: (id: string) => void; intervene: (id: string) => void;
}) {
  const storageKey = 'beings:closed-work-card:' + cardKey;
  const [closed, setClosed] = useState(() => localStorage.getItem(storageKey) === '1');
  const dock = useRef<HTMLElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const linked = new Set(record ? record.targets.map(row => row.id) : [contextId]);
  const goal = progress.targets.find(row => linked.has(row.id) && row.id.startsWith('goal_'));
  const targets = progress.targets.filter(row => goal && row.goalId !== undefined ? row.goalId === goal.id : linked.has(row.id));
  const steps = targets.filter(row => row.id.startsWith('work_') && (!stepIds || stepIds.includes(row.id)));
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
    const confirmation = record && Array.from(document.querySelectorAll('#messages [data-work-confirmation]')).reverse()
      .find(el => el.querySelector('h3')?.textContent === record.title);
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
  if (closed || !task || (!ongoing && !followed.current && !stepIds?.length)) return null;
  const reviewer = task.execution?.reviewer;
  const delivered = task.stage === 'review' || task.stage === 'done';
  const question = !['done', 'cancelled'].includes(task.stage) && task.questions?.find(q => q.status === 'open');
  const summary = question ? question.prompt : task.stage === 'blocked' ? task.decision : delivered && task.result?.files.length
    ? '交付文件 · ' + task.result.files.map(file => file.name).join('、') : undefined;
  const completion = workCompletion(steps);
  const goalState = goal?.stage === 'done' ? '已结项' : '已创建';
  const stageLabel = task === goal ? goalState : workStages[task.stage];
  const displayStage = task === goal && task.stage !== 'done' ? undefined : task.stage;
  const attention = steps.filter(step => step.stage === 'blocked' || step.stage === 'review').length;
  const sameStage = steps.filter(step => step.stage === task.stage).length;
  const title = goal?.title || record?.title || task.title;
  let compact: string = stageLabel;
  if (steps.length > 1) {
    if (!pendingSteps) compact = completion.label;
    else if (task.stage === 'blocked' && attention > sameStage) compact = attention + ' 项待判断';
    else compact = sameStage + ' 项' + stageLabel;
  }
  if (question) compact = '待你答复';
  const navigate = (id: string, action: (id: string) => void) => {
    panel.current?.hidePopover();
    action(id);
  };
  return <aside ref={dock} className={styles.dock} aria-label="正在跟进的任务">
    <button className={styles.trigger} type="button" popoverTarget={panelId} aria-controls={panelId} aria-haspopup="dialog"
      aria-expanded={expanded} aria-label={'任务进度，' + title + '，' + compact} title={title}>
      <Icon name={goal ? 'rail-goal' : 'rail-work'} width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <span className={styles.title}>{title}</span>
      <span className={styles.status} data-stage={displayStage} aria-live={expanded ? 'off' : 'polite'} aria-atomic="true">{compact}</span>
      <Icon name="chat-chevron-down" width="13" height="13" />
    </button>
    <div id={panelId} ref={panel} popover="auto" role="dialog" aria-label="任务进度详情" className={styles.panel}
      onToggle={event => { if (event.target === event.currentTarget) setExpanded(event.newState === 'open'); }}>
      <header>{goal && goal.id !== task.id
        ? <button className={styles.goal} type="button" onClick={() => navigate(goal.id, open)} title={goal.title}>目标 · {goal.title}</button>
        : <span title={record && !goal ? record.title : undefined}>{goal ? '目标进度' : record && record.title !== task.title ? record.title : '任务进度'}</span>}
        {goal?.stage === 'done' && pendingSteps && <small>已结项 · 有追加任务</small>}
      </header>
      <div className={styles.focusTask}>
        <div className={styles.taskHead}><button className={styles.task} type="button" onClick={() => navigate(task.id, open)} aria-label={'在事项中打开「' + task.title + '」'}>
          <strong>{task.title}</strong><Icon name="chat-chevron-right" width="14" height="14" />
        </button><span className={styles.status} role="status" data-stage={displayStage}><WorkStateText value={stageLabel} /></span></div>
        {task !== goal && <small>执行 · {executorNames[task.executor || ''] || task.executor || '未分配'}{'　审核 · ' + (reviewer ? executorNames[reviewer] || reviewer : '人工验收')}
          {task.execution?.reviewing && (reviewer === 'being' ? ' · 已送交 Being' : ' · 审核执行中')}</small>}
        {task.execution?.branch && <small className={styles.summary} title={task.execution.branch}>分支 · {task.execution.branch}</small>}
        {summary && <p className={styles.summary}>{summary}</p>}
        <div className={styles.intervention}>
          {task !== goal && <button type="button" onClick={() => navigate(task.id, intervene)}>{question ? '答复问题' : task.stage === 'review' ? '审核交付' : '处理任务'}</button>}
          {goal && <button type="button" onClick={() => navigate(goal.id, intervene)}>补充目标</button>}
        </div>
      </div>
      {steps.length > 0 && (goal || steps.length > 1) && <details className={styles.steps}>
        <summary>{completion.label}</summary>
        <ul>{steps.map(step => <li key={step.id}><button type="button" onClick={() => navigate(step.id, intervene)}>
          <span>{step.title}</span><span className={styles.status} data-stage={step.stage} title={step.waitingFor}><WorkStateText value={step.waitingFor ? '等待前置' : workStages[step.stage]} /></span>
        </button></li>)}</ul>
      </details>}
      {!!task.history?.length && <details key={task.id} className={styles.history}>
        <summary>状态记录</summary>
        <ol>{task.history.slice().reverse().map((event, i) => <li key={i}>
          <time dateTime={new Date(event.at).toISOString()}>{new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
          {workStages[event.from]} → {workStages[event.to]}
        </li>)}</ol>
      </details>}
      <footer><button type="button" onClick={() => { setClosed(true); localStorage.setItem(storageKey, '1'); }}>隐藏本次进度</button></footer>
    </div>
  </aside>;
}
