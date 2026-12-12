import { useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { SceneTask } from '../../../shared/subagent';
import StatusMark from '../../shared/components/react-bits/status-mark/StatusMark';
import { workPendingDependency, workQueuedLaunch, workStages, type workCompletion, type WorkAttentionEntry, type WorkItem, type WorkStage } from '../../../shared/work/domain';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import { workStatus } from '../../../shared/work/view';
import type { WorkModel } from '../models/work';
import { showTaskField, type TaskDisplay } from '../models/task-view';
import { WorkExecutorMark } from '../sessions/executor-mark';
import { WorkFieldPicker } from '../components/picker';
import { WorkTaskProperties, type TaskPropertyColumns } from '../components/object-properties';
import { WorkCompletion, WorkRunStatusIcon, WorkStageMark } from './stage-mark';
import styles from './task-row.module.scss';

export type WorkTaskMenuAction = { label: string; icon: WorkIconName; run: () => void };
export type WorkTaskMenu = (item: WorkItem, actions?: WorkTaskMenuAction[]) => WorkTaskMenuProps;
export type WorkTaskMenuProps = Pick<ComponentProps<'button'>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;

export const workStageChoices = (Object.keys(workStages) as WorkStage[]).map(value => ({
  value, label: workStages[value], icon: <WorkStageMark stage={value} />, danger: value === 'cancelled',
}));
const rowStageChoices = workStageChoices.filter(choice => choice.value !== 'done');

export function WorkTaskRow({ item, work, menu, open, attention, run, stageGrouped = false, display, columns, projectName, parentTitle, groupedLabel, childProgress, showChildren, active, children, reportError, card, collection, subtask, dragHandle, parentDrop, dropEdge, dragging, dropHandlers, selectionSlot, selecting, checked, onCheck, nested }: {
  item: WorkItem; work: WorkModel; menu: WorkTaskMenuProps; open: () => void;
  attention?: WorkAttentionEntry; run?: SceneTask; stageGrouped?: boolean; display?: TaskDisplay;
  selectionSlot?: boolean; selecting?: boolean; checked?: boolean; onCheck?: () => void; nested?: number;
  parentTitle?: string; projectName?: string; groupedLabel?: string; columns?: TaskPropertyColumns; children?: ReactNode; reportError: (error: unknown) => void;
  childProgress?: ReturnType<typeof workCompletion>; showChildren?: boolean; active?: boolean;
  card?: boolean; collection?: boolean; subtask?: boolean; dragHandle?: ReactNode; parentDrop?: ReactNode; dropEdge?: 'before' | 'after'; dragging?: boolean;
  dropHandlers?: Pick<ComponentProps<'li'>, 'onDragOver' | 'onDragLeave' | 'onDrop'>;
}) {
  const titleId = useId();
  const titleButton = useRef<HTMLButtonElement>(null);
  const [completing, setCompleting] = useState(false);
  const editable = item.id.startsWith('work_');
  const closed = item.stage === 'done' || item.stage === 'cancelled';
  const question = closed ? undefined : (item.questions ?? attention?.questions)?.find(question => question.status === 'open');
  const queued = workQueuedLaunch(item);
  const waiting = workPendingDependency(item, work.snapshot?.items ?? []);
  const signal = queued ? undefined : question ? '待你答复' : item.stage === 'review' ? '待你审核' : item.stage === 'blocked' ? '已阻塞' : waiting ? '等待前置' : undefined;
  const signalDetail = question?.prompt || waiting || (item.stage === 'blocked' ? attention?.reason : undefined);
  const canComplete = !closed && !queued && !signal && !item.runIds.length;
  const stageGroupedCard = !!(collection && card && stageGrouped && editable);
  const currentRun = run?.status ?? item.executions?.at(-1)?.status;
  const showExecution = !display || showTaskField(display, 'execution', false);
  const duplicateRun = collection && (editable && item.stage === 'in_progress' && currentRun === 'running'
    || stageGrouped && (currentRun === 'done' && (closed || item.stage === 'review') || currentRun === 'cancelled' && closed));
  const shownRun = queued ? 'queued' : showExecution && !duplicateRun && (!closed || !editable) ? currentRun : undefined;
  const assignedExecutor = showExecution && (!card || display?.fields.execution === true) && !closed && !shownRun && item.executor;
  const runLabel = shownRun && (editable ? '运行 · ' : '执行会话 · ') + workStatus[shownRun];
  const canSetStage = editable && (!stageGrouped || (collection && !card)) && !closed && item.stage !== 'todo';
  const list = collection && !card;
  const stagePicker = canSetStage && <WorkFieldPicker compact width={180} label="任务阶段" className={styles.property}
    value={item.stage} options={rowStageChoices} onChange={stage => work.moveItems([item.id], stage)}>
    {list && canComplete ? <WorkIcon name="chevron-down" width="12" /> : <WorkStageMark stage={item.stage} />}
  </WorkFieldPicker>;
  async function complete() {
    if (completing) return;
    const row = titleButton.current?.closest('li');
    const sibling = row?.nextElementSibling || row?.previousElementSibling;
    const next = sibling?.querySelector<HTMLButtonElement>('[data-work-item]');
    const group = row?.closest('section')?.querySelector<HTMLButtonElement>('h3 button');
    const action = document.activeElement;
    setCompleting(true);
    try {
      await work.moveItems([item.id], 'done');
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body && document.activeElement !== action) return;
        [titleButton.current, next, group].find(button => button?.offsetWidth)?.focus({ preventScroll: true });
      });
    } catch (error) {
      reportError(error);
    } finally {
      setCompleting(false);
    }
  }

  const signalMark = signal && (!stageGrouped || question || waiting) && <span className={styles.judgment} data-signal={question ? 'question' : waiting ? 'waiting' : item.stage}
      role="img" aria-label={signalDetail ? signal + ' · ' + signalDetail : signal} data-warm-tooltip={signalDetail || signal}>
      <span>{signal}</span>
    </span>;
  const execution = (shownRun || assignedExecutor) && <>
    {shownRun && <span className={styles.run} role="img" data-run-status={shownRun} aria-label={runLabel || undefined} data-warm-tooltip={runLabel || undefined}>
      {shownRun === 'running' ? <StatusMark status="running" color="var(--work-running)" size={14} fillOpacity={0} />
        : <WorkRunStatusIcon status={shownRun} />}
      <span>{editable && shownRun === 'done' ? '执行已完成' : workStatus[shownRun]}</span>
    </span>}
    {assignedExecutor && <span className={styles.run}><WorkExecutorMark executor={assignedExecutor} /></span>}
  </>;
  const stageAction = canComplete && stagePicker;
  const leading = (signalMark || execution || (!list && stageAction)) && <>{signalMark}{execution}{!list && stageAction}</>;
  const priorityColumn = !!display && showTaskField(display, 'priority', false);
  const properties = <WorkTaskProperties compact item={item} work={work} display={display} columns={columns}
    projectName={projectName} parentTitle={parentTitle} groupedLabel={groupedLabel} layout={card ? undefined : 'row'} className={styles.properties}
    leading={leading} trailing={(collection || !card) && showChildren && !!childProgress?.denominator &&
      <span className={styles.childProgress} title={childProgress.label} aria-label={childProgress.label} role="img">
        {childProgress.completed}/{childProgress.denominator}
      </span>} />;
  const state = <span className={styles.state}>
    {canSetStage && !canComplete ? stagePicker : editable ? <WorkCompletion stage={item.stage} className={styles.completion}
      label={canComplete ? '标记完成' : workStages[item.stage]}
      hint={!closed && !canComplete ? workStages[item.stage] + ' · 打开任务可查看完成条件' : undefined}
      action={canComplete ? { 'aria-describedby': titleId, 'aria-disabled': completing || undefined, onClick: () => void complete() } : undefined} />
      : <span className={styles.completion} role="img" aria-label="执行会话" data-warm-tooltip="执行会话">
        <WorkIcon name="session" width="16" height="16" />
      </span>}
  </span>;
  const title = <button ref={titleButton} id={titleId} type="button" className={styles.title} data-work-item={item.id} aria-current={active || undefined}
    data-warm-tooltip={item.title} data-warm-tooltip-overflow="" {...menu} onClick={open}>{item.title}</button>;
  const more = <button className={styles.more} type="button" data-warm-tooltip="更多任务操作"
    data-warm-tooltip-shortcut={menu['aria-keyshortcuts']?.split(' ')[0]} aria-label="更多任务操作" aria-describedby={titleId}
    {...menu} onClick={menu.onContextMenu}><WorkIcon name="more" width={card || columns || subtask ? 14 : 16} /></button>;
  return <li data-task-stage={item.stage} className={styles.entry} data-card={card || undefined} data-collection={!!columns || undefined}
    data-task-collection={collection || undefined} data-stage-grouped={stageGroupedCard || undefined}
    data-subtask={subtask || undefined} data-active={active || undefined}
    data-col-priority={priorityColumn || undefined} data-selection-slot={selectionSlot || undefined}
    data-selecting={selecting || undefined} data-task-depth={nested || undefined}
    data-reorder={dropEdge} data-dragging={dragging || undefined} {...dropHandlers}>
    <div className={styles.row}>
      {dragHandle}
      {selecting && <input className={styles.selection} type="checkbox" aria-label={`选择「${item.title}」`}
        checked={!!checked} disabled={!onCheck} onChange={onCheck} />}
      {(!stageGroupedCard || canComplete) && state}
      {list ? <div className={styles.titleCell}>{title}{stageAction}{more}</div> : title}
      {card ? <div className={styles.cardDetails}>{properties}</div> : properties}
      {!list && more}
    </div>
    {parentDrop}
    {children}
  </li>;
}
