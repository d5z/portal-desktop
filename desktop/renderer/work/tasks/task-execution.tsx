import type { ReactNode } from 'react';
import type { SceneTask } from '../../../shared/subagent';
import type { WorkExecutionVersion, WorkStage } from '../../../shared/work/domain';
import { WorkIcon } from '../../shared/icons/work-icon';
import { markdownText } from '../../shared/components/markdown';
import { workSessionStages, workStatus } from '../../../shared/work/view';
import type { WorkModel } from '../models/work';
import { WorkRunStatusIcon } from './stage-mark';
import detail from '../components/item-details.module.scss';
import styles from '../work.module.scss';

export type TaskExecutionSession = { id: string; task?: SceneTask; result?: WorkExecutionVersion; directory?: string };

const runTime = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function WorkTaskExecution({ deliveryVisible, sessions, activeId, stage, notice, reviewNotice, openDispatch, work, showPreview, syncError, attentionReason, children }: {
  sessions: TaskExecutionSession[]; activeId?: string; stage: WorkStage; notice?: string; reviewNotice?: string; openDispatch?: () => void;
  work: WorkModel; deliveryVisible?: string; showPreview: boolean; syncError: string; attentionReason?: string; children?: ReactNode;
}) {
  const primary = sessions.find(session => session.id === activeId) || sessions[0];
  const status = primary?.task?.status || primary?.result?.status;
  const error = primary?.task?.error;
  const preview = error === attentionReason ? '' : error;
  const summary = preview || (showPreview && primary?.task?.resultPreview
    ? markdownText(primary.task.resultPreview).trim().slice(0, 240) : '');
  const delivered = primary && primary.id === deliveryVisible && status === 'done';
  const state = status && workSessionStages[status] !== stage ? workStatus[status] : primary && !status ? '会话待同步' : '';
  if ((!primary || delivered) && !notice && !reviewNotice && !syncError && !children) return null;

  return <section className={styles.itemPlan} aria-label="进展" data-task-content="progress">
    <header><h3 className={styles.detailSectionTitle}>进展</h3>
      {!delivered && primary?.task && <button type="button" className={detail.textAction} onClick={() => work.select(primary.id)}>
        <WorkIcon name="open" width="14" height="14" />查看执行
      </button>}
    </header>
    {!delivered && state && <p className={detail.executionPreview}>{state}</p>}
    {!delivered && summary && <p className={detail.executionPreview}>{summary}</p>}
    {notice && <div className={detail.dispatchReceipt}>
      <span role="status">{notice}</span>
      {openDispatch && <button type="button" className={detail.textAction} onClick={openDispatch}>查看交办对话</button>}
    </div>}
    {reviewNotice && <p className={detail.executionPreview} role="status">{reviewNotice}</p>}
    {syncError && <p className={styles.itemError} role="alert">{syncError}</p>}
    {children}
  </section>;
}

export function WorkTaskExecutionDetails({ sessions, activeId, work, copyDirectory }: {
  sessions: TaskExecutionSession[]; activeId?: string; work: WorkModel; copyDirectory: (directory: string) => void;
}) {
  if (!sessions.length) return null;
  const primary = sessions.find(session => session.id === activeId) || sessions[0];
  const others = sessions.filter(session => session.id !== primary.id);

  const renderSession = (session: TaskExecutionSession) => {
    const { id, task, result, directory } = session;
    const executor = task?.executor || result?.executor || (task ? 'internal' : undefined);
    const name = executor === 'internal' ? '内置执行器' : work.agents.find(agent => agent.id === executor)?.name || executor;
    const status = task?.status || result?.status;
    const at = task ? new Date(task.endedAt ?? task.createdAt) : result && new Date(result.at);
    const title = task?.brief?.split('\n', 1)[0] || name;
    return <div className={detail.executionSession} key={id}>
      <div className={detail.executionSessionHead}>
        {status && <WorkRunStatusIcon status={status} />}
        <div>
          {title && <strong title={title}>{title}</strong>}
          <small>
            {status ? workStatus[status] : '会话待同步'}
            {name && name !== title && <> · {name}</>}
            {at && <> · <time dateTime={at.toISOString()}>{runTime.format(at)}</time></>}
          </small>
        </div>
        {task && <button type="button" className={detail.textAction} onClick={() => work.select(id)}>
          <WorkIcon name="open" width="14" height="14" />查看会话
        </button>}
      </div>
      {task?.error && <p className={detail.executionPreview}>{task.error}</p>}
      {directory && <details className={detail.sessionDirectory}>
        <summary>会话工作目录</summary>
        <div><span>{directory}</span><button type="button" className={detail.textAction} onClick={() => copyDirectory(directory)}>复制目录</button></div>
      </details>}
    </div>;
  };

  return <>
    {renderSession(primary)}
    {!!others.length && <details className={styles.executionHistory} {...work.disclosure('runs')}>
      <summary className={styles.detailDisclosure}><WorkIcon name="time" width="14" height="14" />
        <span>其他会话 <small>{others.length}</small></span><WorkIcon name="chevron-right" width="14" height="14" />
      </summary>
      {others.map(session => renderSession(session))}
    </details>}
  </>;
}
