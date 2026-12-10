import type { ComponentProps } from 'react';
import { workPriorities, workStages, workTaskOwner, type WorkProjectRules, type WorkItem } from '../../../shared/work';
import { Icon } from '../../shared/icons/icon';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkStageMark } from './work-stage-mark';
import styles from './work.module.scss';

export function WorkTaskRow({ item, rules, parentTitle, notice, childProgress, children, ...button }: {
  item: WorkItem; rules?: WorkProjectRules; parentTitle?: string; notice?: string;
  childProgress?: { completed: number; total: number; label: string };
} & ComponentProps<'button'>) {
  const { worker, review, executor } = workTaskOwner(item, rules);
  const openQuestion = item.stage !== 'done' && item.stage !== 'cancelled' && item.questions?.find(question => question.status === 'open');
  const signal = openQuestion ? '待你答复' : item.reason || item.stage === 'blocked' ? workStages.blocked
    : item.stage === 'review' ? workStages.review : undefined;
  const context = [parentTitle && `上级任务 · ${parentTitle}`, notice].filter(Boolean).join(' · ');
  const { labels, dueDate } = item;
  const hasMetadata = signal || context || item.workspace || worker || review || labels.length || dueDate || childProgress;
  return <li data-task-stage={item.stage}>
    <button type="button" data-work-item={item.id} aria-description={workStages[item.stage]} {...button}>
      <span className={styles.taskRowPriority}>
        {item.priority !== 'none' && <span data-priority={item.priority} title={workPriorities[item.priority] + '优先级'} role="img"
          aria-label={workPriorities[item.priority] + '优先级'}><i /><i /><i /><i /></span>}
      </span>
      <span className={styles.taskRowMark} title={workStages[item.stage]}><WorkStageMark stage={item.stage} /></span>
      <span className={styles.taskListName}><strong title={item.title}>{item.title}</strong></span>
      {hasMetadata ? <span className={styles.taskRowMetadata} data-work-row-properties="">
        {signal && <span className={styles.taskRowSignal} data-blocked={!openQuestion && (item.reason || item.stage === 'blocked') ? '' : undefined}
          title={(openQuestion && openQuestion.prompt) || item.reason || signal}>{signal}</span>}
        {context && context !== item.reason && <small title={context}>{context}</small>}
        {item.workspace && <small className={styles.branchName} title={item.workspace.directory}>{item.workspace.branch}</small>}
        {worker && <span className={styles.taskListExecutor}><WorkExecutorMark executor={worker} showName /></span>}
        {review && <span className={styles.taskListExecutor}>{executor ? <>审核 · <WorkExecutorMark executor={executor} showName /></> : '人工验收'}</span>}
        {labels.length > 0 && <span className={styles.taskRowLabels} title={labels.join('、')}>
          {labels.slice(0, 2).map((label, index) => <span key={index}>{label}</span>)}
          {labels.length > 2 && <span>+{labels.length - 2}</span>}
        </span>}
        {dueDate && <time className={styles.taskRowFact} dateTime={dueDate} title={'截止日期 · ' + dueDate}><Icon name="chat-clock" width="12" height="12" />
          {dueDate.slice(5).replace('-', '/')}</time>}
        {childProgress && <span title={childProgress.label} aria-label={childProgress.label} role="img">{childProgress.completed}/{childProgress.total}</span>}
      </span> : null}
    </button>
    {children}
  </li>;
}
