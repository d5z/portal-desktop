import type { SceneTask } from '../../../shared/types';
import type { WorkRecentArtifact } from '../../../shared/work';
import { FileTypeIcon } from '../../shared/components/file-type-icon';
import { LocalFileLink } from '../../shared/components/local-file-link';
import { Icon } from '../../shared/icons/icon';
import styles from './work.module.scss';
import { WorkDeliverySummaryList } from './work-delivery-review';
import type { WorkDeliverySummary } from '../../../shared/work-review';

const deliveryTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function WorkArtifactFile({ file }: { file: WorkRecentArtifact['file'] }) {
  return <div className={styles.artifactFile}>
    <LocalFileLink path={file.path} showIndicator={false}>
      <FileTypeIcon path={file.name} compact />
      <span className={styles.artifactLabel} title={file.name}>{file.name}</span>
    </LocalFileLink>
  </div>;
}

export function WorkArtifactsPanel({ artifacts, tasks, openSource, deliveries, openTask }: {
  artifacts: WorkRecentArtifact[];
  tasks: SceneTask[];
  openSource: (taskId: string, resultId: string) => void;
  deliveries?: WorkDeliverySummary[];
  openTask: (taskId: string) => void;
}) {
  const sourceIds = new Set(tasks.map(task => task.id));

  return <section className={styles.artifactPanel} aria-label="产物列表">
    <WorkDeliverySummaryList rows={deliveries} open={openTask} />
    {!!artifacts.length && <header className={styles.collectionHeading}><h2>最近产物 <small>{artifacts.length} 个文件</small></h2></header>}
    {artifacts.length ? <table className={styles.artifactTable} aria-label="最近交付的产物" role="table">
      <thead role="rowgroup">
        <tr role="row">
          <th scope="col" role="columnheader">文件名</th>
          <th scope="col" role="columnheader">来源任务</th>
          <th scope="col" role="columnheader" className={styles.artifactVersion}>交付版本</th>
          <th scope="col" role="columnheader" className={styles.artifactTime}>交付时间</th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {artifacts.map(({ file, title, at, resultId, taskId, deliveryVersion }) => <tr key={file.path} role="row">
          <td role="cell" className={styles.artifactName}><WorkArtifactFile file={file} /></td>
          <td role="cell" className={styles.artifactSource}>
            {sourceIds.has(taskId) ? <button type="button" aria-label={`查看 ${file.name} 的来源会话`} title={title} onClick={() => openSource(taskId, resultId)}>
              <Icon name="rail-chat" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <span className={styles.artifactLabel}>{title || '来源会话'}</span>
            </button> : <span className={styles.artifactLabel} title={title}>{title || '—'}</span>}
          </td>
          <td role="cell" className={styles.artifactVersion}>{deliveryVersion ? `第 ${deliveryVersion} 版` : '—'}</td>
          <td role="cell" className={styles.artifactTime}><time dateTime={new Date(at).toISOString()}>{deliveryTime.format(at)}</time></td>
        </tr>)}
      </tbody>
    </table> : !deliveries?.length && <div className={styles.empty}><h2>暂无产物</h2><p>任务交付的文件会显示在这里。</p></div>}
  </section>;
}
