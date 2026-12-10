import type { SceneTask } from '../../../shared/types';
import type { WorkExecutionVersion } from '../../../shared/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import { markdownText } from '../../shared/components/markdown';
import { workStatus, type WorkModel } from '../models/work';
import { WorkRunStatusIcon } from './work-stage-mark';
import detail from './work-item-details.module.scss';
import styles from './work.module.scss';

export type TaskExecutionSession = { id: string; task?: SceneTask; result?: WorkExecutionVersion; directory?: string };

const runTime = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function WorkTaskExecution({ sessions, activeId, notice, reviewNotice, openDispatch, work, copyDirectory, showPreview }: {
  sessions: TaskExecutionSession[]; activeId?: string; notice?: string; reviewNotice?: string; openDispatch?: () => void;
  work: WorkModel; copyDirectory: (directory: string) => void; showPreview: boolean;
}) {
  const primary = sessions.find(session => session.id === activeId) || sessions[0];
  const others = primary ? sessions.filter(session => session.id !== primary.id) : [];
  if (!primary && !notice && !reviewNotice) return null;

  const renderSession = (session: TaskExecutionSession, main = false) => {
    const { id, task, result, directory } = session;
    const executor = task?.executor || result?.executor || (task ? 'internal' : undefined);
    const name = executor === 'internal' ? '内置执行器' : work.agents.find(agent => agent.id === executor)?.name || executor;
    const status = task?.status || result?.status;
    const at = task ? new Date(task.endedAt ?? task.createdAt) : result && new Date(result.at);
    const title = task?.brief?.split('\n', 1)[0] || name;
    const preview = task?.error || (main && showPreview && task?.resultPreview
      ? markdownText(task.resultPreview).trim().slice(0, 240) : '');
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
          <WorkIcon name="open" width="14" height="14" />{main && id === activeId ? '查看进展' : '查看会话'}
        </button>}
      </div>
      {preview && <p className={detail.executionPreview}>{preview}</p>}
      {directory && <details className={detail.sessionDirectory}>
        <summary>会话工作目录</summary>
        <div><span>{directory}</span><button type="button" className={detail.textAction} onClick={() => copyDirectory(directory)}>复制目录</button></div>
      </details>}
    </div>;
  };

  return <section className={styles.itemPlan} aria-label="执行进展">
    <header><h3 className={styles.detailSectionTitle}>执行进展</h3></header>
    {notice && <div className={detail.dispatchReceipt}>
      <span role="status">{notice}</span>
      {openDispatch && <button type="button" className={detail.textAction} onClick={openDispatch}>查看交办对话</button>}
    </div>}
    {reviewNotice && <p className={detail.executionPreview} role="status">{reviewNotice}</p>}
    {primary && renderSession(primary, true)}
    {!!others.length && <details className={styles.executionHistory} {...work.disclosure('runs')}>
      <summary className={styles.detailDisclosure}><WorkIcon name="time" width="14" height="14" />
        <span>其他会话 <small>{others.length}</small></span><WorkIcon name="chevron-right" width="14" height="14" />
      </summary>
      {others.map(session => renderSession(session))}
    </details>}
  </section>;
}
