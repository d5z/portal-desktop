import { useLayoutEffect, useRef, useState } from 'react';
import { animate } from 'motion/mini';
import { WorkStateText } from '../../shared/components/work-state-text';
import { workCompletion, workStages } from '../../../shared/work';
import type { WorkSceneProgress, WorkSplitView } from '../../../shared/work-split';
import { Icon } from '../../shared/icons/icon';
import styles from './work-run-dock.module.scss';

const focusOrder = { in_progress: 3, review: 2, blocked: 2, todo: 1, backlog: 1, done: 1, cancelled: 0 } as const;
const executorNames: Record<string, string> = { being: 'Being', internal: '内置 Subagent', codex: 'Codex', deepseek: 'DeepSeek' };

export function WorkRunDock({ contextId, messageId, stepIds, record, cardKey, progress, open, intervene }: {
  contextId: string; messageId?: string; stepIds?: string[]; record?: WorkSplitView; cardKey: string; progress: WorkSceneProgress; open: (id: string) => void; intervene: (id: string) => void;
}) {
  const storageKey = 'beings:closed-work-card:' + cardKey;
  const [closed, setClosed] = useState(() => localStorage.getItem(storageKey) === '1');
  const dock = useRef<HTMLElement>(null);
  const linked = new Set(record ? record.targets.map(row => row.id) : [contextId]);
  const goal = progress.targets.find(row => linked.has(row.id) && row.id.startsWith('goal_'));
  const targets = progress.targets.filter(row => goal && row.goalId !== undefined ? row.goalId === goal.id : linked.has(row.id));
  const steps = targets.filter(row => row.id.startsWith('work_') && (!stepIds || stepIds.includes(row.id)));
  const pendingSteps = steps.some(row => row.stage !== 'done' && row.stage !== 'cancelled');
  const task = goal?.stage === 'done' && !pendingSteps ? goal : steps.reduce<typeof goal>((current, next) => {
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
    const started = run && previousRun.current !== run;
    previousRun.current = run;
    if (closed || !started || !task || !dock.current) return;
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
  const summary = task.stage === 'blocked' ? task.decision : delivered && task.result?.files.length
    ? '交付文件 · ' + task.result.files.map(file => file.name).join('、') : undefined;
  return <aside ref={dock} className={styles.dock} aria-label="正在跟进的任务">
    <header>{goal && goal.id !== task.id
      ? <button className={styles.goal} type="button" onClick={() => open(goal.id)} title={goal.title}>目标 · {goal.title}</button>
      : <span>{record && record.title !== task.title && !goal ? record.title : 'Being 编排'}</span>}
      {goal && goal.id !== task.id && <small className={styles.goalStage}>{goal.stage === 'done' && pendingSteps ? '已结项 · 有追加任务' : workStages[goal.stage]}</small>}
      <button type="button" aria-label="关闭任务进度" onClick={() => { setClosed(true); localStorage.setItem(storageKey, '1'); }}><Icon name="chat-close" width="13" height="13" /></button>
    </header>
    <button className={styles.task} type="button" onClick={() => open(task.id)} aria-label={'在 Work 中打开「' + task.title + '」'}>
      <strong><span>{task.title}</span><Icon name="chat-chevron-right" width="14" height="14" /></strong>
      <span className={styles.status} role="status" data-stage={task.stage}><i /><WorkStateText value={workStages[task.stage] + (task.execution?.reviewing ? reviewer === 'being' ? ' · 已送交 Being' : ' · 审核执行中' : '')} /></span>
      {!task.id.startsWith('goal_') && <span className={styles.route}>执行 · {executorNames[task.executor || ''] || task.executor || '未分配'}{' → 审核 · ' + (reviewer ? executorNames[reviewer] || reviewer : '人工验收')}</span>}
      {task.execution?.branch && <small className={styles.summary} title={task.execution.branch}>分支 · {task.execution.branch}</small>}
      {summary && <small className={styles.summary}>{summary}</small>}
    </button>
    <div className={styles.intervention}>
      {task.id.startsWith('work_') && <button type="button" onClick={() => intervene(task.id)}>{task.stage === 'review' ? '审核交付' : '处理任务'}</button>}
      {goal && <button type="button" onClick={() => intervene(goal.id)}>补充目标</button>}
    </div>
    {steps.length > 0 && (goal || steps.length > 1) && <details className={styles.steps}>
      <summary>{workCompletion(steps).label}</summary>
      <ul>{steps.map(step => <li key={step.id}><button type="button" onClick={() => intervene(step.id)}>
        <span>{step.title}</span><WorkStateText value={workStages[step.stage]} />
      </button></li>)}</ul>
    </details>}
    {!!task.history?.length && <details key={task.id} className={styles.history}>
      <summary>状态记录</summary>
      <ol>{task.history.slice().reverse().map((event, i) => <li key={i}>
        <time dateTime={new Date(event.at).toISOString()}>{new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
        {workStages[event.from]} → {workStages[event.to]}
      </li>)}</ol>
    </details>}
  </aside>;
}
