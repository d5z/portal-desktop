import { useId, useRef, useState, type FormEvent } from 'react';
import type { SceneTask, WorkProject } from '../../../shared/types';
import { workReviewExecution, type WorkItem, type WorkRecentArtifact } from '../../../shared/work';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import { EmptyResults } from '../../shared/components/empty-results';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import { LocalFileDirectory } from '../../shared/components/local-file-link';
import { WorkChoiceList, WorkPopover } from './work-picker';
import material from './work-materials.module.scss';
import styles from './work.module.scss';

const deliveryTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function WorkArtifactsPanel({ artifacts, tasks, openSource }: {
  artifacts: WorkRecentArtifact[];
  tasks: SceneTask[];
  openSource: (taskId: string, resultId: string) => void;
}) {
  const sourceIds = new Set(tasks.map(task => task.id));

  return <section data-work-scroll="page" className={styles.artifactPanel} aria-label="交付文件列表">
    {!!artifacts.length && <header className={styles.collectionHeading}><h2>最近交付文件 <small>{artifacts.length} 个</small></h2></header>}
    {artifacts.length ? <table className={styles.artifactTable} aria-label="最近交付的文件" role="table">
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
              <WorkIcon name="conversation" width="14" height="14" />
              <span className={styles.artifactLabel}>{title || '来源会话'}</span>
            </button> : <span className={styles.artifactLabel} title={title}>{title || '—'}</span>}
          </td>
          <td role="cell" className={styles.artifactVersion}>{deliveryVersion ? `第 ${deliveryVersion} 版` : '—'}</td>
          <td role="cell" className={styles.artifactTime}><time dateTime={new Date(at).toISOString()}>{deliveryTime.format(at)}</time></td>
        </tr>)}
      </tbody>
    </table> : <EmptyResults quiet title="暂无交付文件" />}
  </section>;
}

function materialName(value: string) {
  const url = URL.parse(value);
  if (url?.protocol !== 'https:') return { label: value.split(/[\\/]/).at(-1) || value };
  const host = url.hostname.replace(/^www\./, '');
  const part = url.pathname.split('/').filter(Boolean).at(-1);
  if (!part) return { label: host, url };
  let label: string;
  try { label = decodeURIComponent(part); } catch { label = part; }
  return { label, host, url };
}

export function WorkMaterialLink({ value, openLink }: { value: string; openLink: (url: string) => void }) {
  const { label, host, url } = materialName(value);
  return url ? <button className={material.link} type="button" title={value} onClick={() => openLink(value)}>
    <span className={material.linkIcon}><WorkIcon name="link" width="20" height="20" /></span>
    <span className={material.linkLabel}>
      <span className={material.name}>{label}</span>
      {host && <span className={material.host}>{host}</span>}
    </span>
    <span className={material.openIcon}><WorkIcon name="open" width="14" height="14" /></span>
  </button> : <WorkArtifactFile file={{ path: value, name: label }} />;
}

export function WorkTaskMaterials({ item, openLink }: { item: WorkItem; openLink: (url: string) => void }) {
  if (!item.artifacts.length) return null;
  return <section className={material.task} aria-labelledby="task-materials-heading">
    <h3 id="task-materials-heading" className={material.title}>产物 <span className={material.titleCount}>{item.artifacts.length}</span></h3>
    <ul className={material.list}>{item.artifacts.map(value => <li key={value} className={material.row}>
      <WorkMaterialLink value={value} openLink={openLink} />
    </li>)}</ul>
  </section>;
}

export function WorkMaterialEditor({ item, work, close, back }: {
  item: WorkItem; work: WorkModel; close: () => void; back: () => void;
}) {
  const value = work.taskTextDrafts.get(item.id)?.link || '';
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  function setValue(link: string) {
    work.taskTextDrafts.set(item.id, { ...work.taskTextDrafts.get(item.id), link });
    work.changed();
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !value.trim()) return;
    const endpoint = work.endpoint;
    setSaving(true);
    setError('');
    try {
      await work.workRequest('items/' + item.id + '/artifacts', 'POST', { value: value.trim() });
      if (endpoint !== work.endpoint) return;
      setValue('');
      await work.refresh();
      close();
    } catch (failure) {
      if (endpoint === work.endpoint) setError((failure as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return <form className={material.form} onSubmit={save}>
    <label>产物链接或路径
      <input className={styles.textField} aria-label="产物链接或路径" placeholder="链接或项目内文件路径"
        autoFocus required readOnly={saving} value={value} onChange={event => setValue(event.target.value)} />
    </label>
    {error && <p className={material.alert} role="alert">{error}</p>}
    <div className={material.actions}>
      <button type="button" disabled={saving} onClick={back}>返回</button>
      <button type="submit" disabled={saving || !value.trim()}>添加产物</button>
    </div>
  </form>;
}

export function WorkProjectMaterials({ project, items, work, openLink, directory }: {
  project: WorkProject; items: WorkItem[]; work: WorkModel; openLink: (url: string) => void; directory?: string;
}) {
  const menuId = useId();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const [target, setTarget] = useState('');
  const item = items.find(row => row.id === target);
  if (!items.length) return null;
  const references = items.flatMap(owner => owner.artifacts.map(value => ({ owner, value })));
  const deliveries = items.flatMap(owner => (owner.executions || []).filter(run => run.status === 'done' && run.deliveryVersion !== undefined)
    .map(run => ({ owner, run, pending: owner.stage === 'review' && owner.executions?.at(-1)?.status === 'done' && workReviewExecution(owner)?.resultId === run.resultId })))
    .sort((left, right) => right.run.at - left.run.at);
  const sessionIds = new Set(work.threads.flatMap(thread => thread.tasks.map(task => task.id)));

  return <LocalFileDirectory.Provider value={directory}><section className={material.project} aria-label="项目资料与成果">
    {!!(references.length || deliveries.length) && <details {...work.disclosure('project-materials:' + project.id)}>
      <summary className={material.projectToggle}>
        <WorkIcon name="file" width="14" height="14" />项目资料与成果<WorkIcon name="chevron-right" width="14" height="14" />
      </summary>
      <div className={material.projectBody}>
        {!!references.length && <div>
          <h3 className={material.sectionLabel}>任务资料</h3>
          <ul className={material.list}>{references.map(({ owner, value }) => <li key={JSON.stringify([owner.id, value])} className={material.row}>
            <WorkMaterialLink value={value} openLink={openLink} />
            <button className={material.source} type="button" title={owner.title} onClick={() => work.select(owner.id)}><span>{owner.title}</span></button>
          </li>)}</ul>
        </div>}
        {!!deliveries.length && <div>
          <h3 className={material.sectionLabel}>交付成果</h3>
          <ul className={material.list}>{deliveries.map(({ owner, run, pending }) => <li className={material.delivery} key={run.resultId}>
            <div className={material.projectSummary}>
              <button className={material.source} type="button" title={owner.title}
                aria-label={`查看 ${owner.title} v${run.deliveryVersion}`}
                onClick={() => pending || !sessionIds.has(run.taskId) ? work.select(owner.id) : work.select(run.taskId, run.resultId)}>
                <span>{owner.title}</span>
              </button>
              <span className={material.meta}><span>v{run.deliveryVersion}</span><time dateTime={new Date(run.at).toISOString()}>{deliveryTime.format(run.at)}</time>
                {(owner.acceptedResultId ? owner.acceptedResultId === run.resultId : owner.acceptedDeliveryVersion === run.deliveryVersion) ? <span>已采纳</span> : pending ? <span>待审阅</span> : null}
              </span>
            </div>
            {!!run.files?.length && <div className={material.deliveryFiles}>{run.files.map(file => <WorkArtifactFile key={file.path} file={file} />)}</div>}
          </li>)}</ul>
        </div>}
      </div>
    </details>}
    <button ref={menuTrigger} className={material.add} type="button" aria-haspopup="dialog" aria-expanded={adding} popoverTarget={menuId}>
      <WorkIcon name="add" width="14" height="14" />添加资料到任务
    </button>
    <WorkPopover id={menuId} label="添加资料到项目任务" onOpenChange={open => {
      setAdding(open);
      if (!open) setTarget('');
    }}>
      {adding && (item ? <WorkMaterialEditor key={item.id} item={item} work={work} back={() => setTarget('')} close={() => {
        document.getElementById(menuId)?.hidePopover();
        menuTrigger.current?.focus({ preventScroll: true });
      }} /> : <WorkChoiceList label="选择资料所属任务" searchLabel="搜索项目任务"
        options={items.map(row => ({ value: row.id, label: row.title, detail: deliveryTime.format(row.createdAt) }))}
        onSelect={setTarget} drillDown />)}
    </WorkPopover>
  </section></LocalFileDirectory.Provider>;
}
