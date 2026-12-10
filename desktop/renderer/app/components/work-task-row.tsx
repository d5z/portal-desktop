import { useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { SceneTask } from '../../../shared/types';
import StatusMark from '../../shared/components/react-bits/status-mark/StatusMark';
import { workStages, type WorkAttentionEntry, type WorkItem, type WorkStage } from '../../../shared/work';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import { workStatus, type WorkModel } from '../models/work';
import { showTaskField, type TaskDisplay } from '../models/work-task-view';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkFieldPicker } from './work-picker';
import { WorkTaskProperties, type TaskPropertyColumns } from './work-object-properties';
import { WorkCompletion, WorkStageMark } from './work-stage-mark';
import styles from './work-task-row.module.scss';

export type WorkTaskMenuAction = { label: string; icon: WorkIconName; run: () => void };
export type WorkTaskMenu = (item: WorkItem, actions?: WorkTaskMenuAction[]) => WorkTaskMenuProps;
export type WorkTaskMenuProps = Pick<ComponentProps<'button'>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;

export const workStageChoices = (Object.keys(workStages) as WorkStage[]).map(value => ({
  value, label: workStages[value], icon: <WorkStageMark stage={value} />, danger: value === 'cancelled',
}));
const rowStageChoices = workStageChoices.filter(choice => choice.value !== 'done');

export function WorkTaskRow({ item, work, menu, open, attention, run, showStage = true, display, columns, projectName, parentTitle, children, reportError, card, subtask, dragHandle, parentDrop, dropEdge, dragging, dropHandlers }: {
  item: WorkItem; work: WorkModel; menu: WorkTaskMenuProps; open: () => void;
  attention?: WorkAttentionEntry; run?: SceneTask; showStage?: boolean; display?: TaskDisplay;
  parentTitle?: string; projectName?: string; columns?: TaskPropertyColumns; children?: ReactNode; reportError: (error: unknown) => void;
  card?: boolean; subtask?: boolean; dragHandle?: ReactNode; parentDrop?: ReactNode; dropEdge?: 'before' | 'after'; dragging?: boolean;
  dropHandlers?: Pick<ComponentProps<'li'>, 'onDragOver' | 'onDragLeave' | 'onDrop'>;
}) {
  const titleId = useId();
  const titleButton = useRef<HTMLButtonElement>(null);
  const [completing, setCompleting] = useState(false);
  const editable = item.id.startsWith('work_');
  const closed = item.stage === 'done' || item.stage === 'cancelled';
  const judgment = [(item.questions ?? attention?.questions)?.some(question => question.status === 'open') && '待你答复',
    item.stage === 'review' && '待你审核', item.stage === 'blocked' && '需要你解阻'].filter(Boolean).join(' · ');
  const canComplete = !closed && !judgment && !item.runIds.length;
  const currentRun = run?.status ?? item.executions?.at(-1)?.status;
  const showExecution = !display || showTaskField(display, 'execution', false);
  const shownRun = showExecution && (!closed || !editable) ? currentRun : undefined;
  const assignedExecutor = showExecution && (!card || display?.fields.execution === true) && !closed && !shownRun && item.executor;
  const runLabel = shownRun && (editable ? '运行 · ' : '执行会话 · ') + workStatus[shownRun];
  const runIcon = shownRun === 'queued' ? 'time' : shownRun === 'done' ? 'check'
    : shownRun === 'unknown' ? 'info' : shownRun === 'cancelled' ? 'stop' : 'error';
  const stage = editable && showStage && !closed && item.stage !== 'todo' && <WorkFieldPicker compact label="任务阶段" className={styles.property}
    value={item.stage} options={rowStageChoices} onChange={stage => work.moveItems([item.id], stage)} />;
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

  const details = <>
    {judgment && <span className={styles.judgment} role="img" aria-label={judgment} data-warm-tooltip={judgment}>
      <WorkIcon name="question" width="14" height="14" />
    </span>}
    {shownRun && <span className={styles.run} role="img" data-run-status={shownRun} aria-label={runLabel || undefined} data-warm-tooltip={runLabel || undefined}>
      {shownRun === 'running' ? <StatusMark status="running" color="var(--work-running)" size={14} fillOpacity={0} />
        : <WorkIcon name={runIcon} width="14" height="14" />}
      <span>{workStatus[shownRun]}</span>
    </span>}
    {assignedExecutor && <span className={styles.run}><WorkExecutorMark executor={assignedExecutor} /></span>}
    {columns && stage}
    <WorkTaskProperties compact item={item} work={work} display={display} columns={columns} projectName={projectName} parentTitle={parentTitle}
      className={styles.properties} leading={columns ? undefined : stage} />
  </>;

  return <li data-task-stage={item.stage} className={styles.entry} data-card={card || undefined} data-collection={!!columns || undefined}
    data-subtask={subtask || undefined}
    data-reorder={dropEdge} data-dragging={dragging || undefined} {...dropHandlers}>
    <div className={styles.row}>
      {dragHandle}
      {editable ? <WorkCompletion stage={closed ? item.stage : 'todo'} className={styles.completion}
        label={canComplete ? '标记完成' : closed ? workStages[item.stage] : '未完成'}
        hint={!closed && !canComplete ? '打开任务可查看完成条件' : undefined}
        action={canComplete ? { 'aria-describedby': titleId, 'aria-disabled': completing || undefined, onClick: () => void complete() } : undefined} />
        : <span className={styles.completion} role="img" aria-label="执行会话" data-warm-tooltip="执行会话">
          <WorkIcon name="session" width={card || columns || subtask ? 16 : 14} height={card || columns || subtask ? 16 : 14} />
        </span>}
      <button ref={titleButton} id={titleId} type="button" className={styles.title} data-work-item={item.id}
        data-warm-tooltip={item.title} data-warm-tooltip-overflow=""
        {...menu} onClick={open}>{item.title}</button>
      {card ? <div className={styles.cardDetails}>{details}</div> : details}
      <button className={styles.more} type="button" data-warm-tooltip="更多任务操作"
        data-warm-tooltip-shortcut={menu['aria-keyshortcuts']?.split(' ')[0]} aria-label="更多任务操作" aria-describedby={titleId}
        {...menu} onClick={menu.onContextMenu}><WorkIcon name="more" width={card || columns || subtask ? 14 : 16} height={card || columns || subtask ? 14 : 16} /></button>
    </div>
    {parentDrop}
    {children}
  </li>;
}
