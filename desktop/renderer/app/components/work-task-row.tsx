import type { ComponentProps, CSSProperties, MouseEventHandler, ReactNode, Ref } from 'react';
import { workPriorities, workStages, workTaskOwner, type WorkProjectRules, type WorkItem } from '../../../shared/work';
import { WorkStateText } from '../../shared/components/work-state-text';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkStageMark } from './work-stage-mark';
import styles from './work.module.scss';

export function WorkTaskRow({ item, rules, parentTitle, notice, showStage = true, compactList = false, projectName, properties, leading, rowRef, rowStyle, dragging, onContextMenu, ...button }: {
  item: WorkItem; rules?: WorkProjectRules; parentTitle?: string; notice?: string; showStage?: boolean;
  compactList?: boolean; projectName?: string; properties?: ReactNode;
  leading?: ReactNode; rowRef?: Ref<HTMLLIElement>; rowStyle?: CSSProperties;
  dragging?: boolean; onContextMenu?: MouseEventHandler<HTMLElement>;
} & Omit<ComponentProps<'button'>, 'onContextMenu'>) {
  const { review, executor } = workTaskOwner(item, rules);
  return <li ref={rowRef} onContextMenu={onContextMenu} style={rowStyle} data-task-stage={item.stage}
    data-dragging={dragging || undefined} className={properties ? styles.taskRowWithProperties : leading ? styles.taskRowWithLeading : undefined}>
    {leading && <div className={styles.taskRowLeading}>{leading}</div>}
    <button type="button" title={item.title} data-work-item={item.id} {...button}>
      {compactList && !leading && <span className={styles.taskRowStage}><WorkStageMark stage={item.stage} /><WorkStateText value={workStages[item.stage]} /></span>}
      <span className={styles.taskListName}>
        <strong title={item.title}>{item.title}</strong>
        {!compactList && item.workspace && <small className={styles.branchName} title={item.workspace.directory}>{item.workspace.branch}</small>}
        {(parentTitle || notice) && <small>{[parentTitle && `上级任务 · ${parentTitle}`, notice].filter(Boolean).join(' · ')}</small>}
      </span>
      {compactList && !properties && (projectName || item.priority !== 'none' || item.dueDate) && <span className={styles.planRowMeta}>
        {projectName && <span title={projectName}>{projectName}</span>}
        {item.priority !== 'none' && <span title="优先级">{workPriorities[item.priority]}</span>}
        {item.dueDate && <time dateTime={item.dueDate}>{item.dueDate}{item.dueTime && ` ${item.dueTime.time} ${item.dueTime.timeZone}`}</time>}
      </span>}
      {!compactList && (executor || review) && <span className={styles.taskListExecutor}>{executor
        ? <>{review && '审核 · '}<WorkExecutorMark executor={executor} showName /></> : '人工验收'}</span>}
      {!compactList && showStage && <span className={styles.taskRowStage}><WorkStageMark stage={item.stage} /><WorkStateText value={workStages[item.stage]} /></span>}
    </button>
    {properties && <div className={styles.taskRowProperties}>{properties}</div>}
  </li>;
}
