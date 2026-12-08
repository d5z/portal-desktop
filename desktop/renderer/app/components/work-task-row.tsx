import type { ComponentProps } from 'react';
import { workStages, workTaskOwner, type WorkProjectRules, type WorkItem } from '../../../shared/work';
import { WorkStateText } from '../../shared/components/work-state-text';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkStageMark } from './work-stage-mark';
import styles from './work.module.scss';

export function WorkTaskRow({ item, rules, parentTitle, notice, showStage = true, children, ...button }: {
  item: WorkItem; rules?: WorkProjectRules; parentTitle?: string; notice?: string; showStage?: boolean;
} & ComponentProps<'button'>) {
  const { worker, review, executor } = workTaskOwner(item, rules);
  return <li data-task-stage={item.stage}>
    <button type="button" data-work-item={item.id} {...button}>
      {showStage && <span className={styles.taskRowMark}><WorkStageMark stage={item.stage} /></span>}
      <span className={styles.taskListName}>
        <strong title={item.title}>{item.title}</strong>
        {item.workspace && <small className={styles.branchName} title={item.workspace.directory}>{item.workspace.branch}</small>}
        {(parentTitle || notice) && <small>{[parentTitle && `上级任务 · ${parentTitle}`, notice].filter(Boolean).join(' · ')}</small>}
      </span>
      {(worker || review) && <span className={styles.taskListExecutor}>
        {worker && <WorkExecutorMark executor={worker} showName />}
        {review && <span>{executor ? <>审核 · <WorkExecutorMark executor={executor} showName /></> : '人工验收'}</span>}
      </span>}
      {showStage && <span className={styles.taskRowStage}><WorkStateText value={workStages[item.stage]} /></span>}
    </button>
    {children}
  </li>;
}
