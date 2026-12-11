import { useState, type FormEvent } from 'react';
import type { WorkProject } from '../../../shared/types';
import { WorkIcon } from '../../shared/icons/work-icon';
import { LocalFileDirectory } from '../../shared/components/local-file-link';
import material from './work-materials.module.scss';
import { workReviewExecution, type WorkItem } from '../../../shared/work';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import type { WorkModel } from '../models/work';
import styles from './work.module.scss';

const deliveryTime = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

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
  </button> : <WorkArtifactFile file={{ path: value, name: label }} showIndicator={false} />;
}

export function WorkTaskMaterials({ item, openLink }: { item: WorkItem; openLink: (url: string) => void }) {
  if (!item.artifacts.length) return null;
  return <section className={material.task} aria-labelledby="task-materials-heading" data-task-content="materials">
    <h3 id="task-materials-heading" className={material.title}>相关资料</h3>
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

export function WorkProjectMaterials({ project, items, work, openLink, openTask, directory }: {
  project: WorkProject; items: WorkItem[]; work: WorkModel; openLink: (url: string) => void; directory?: string;
  openTask: (item: WorkItem, opener: HTMLButtonElement) => void;
}) {
  const [disclosure] = useState(() => work.disclosure('project-materials:' + project.id));
  const [open, setOpen] = useState(disclosure.open ?? false);
  const references = items.flatMap(owner => owner.artifacts.map(value => ({ owner, value })));
  const deliveries = items.flatMap(owner => (owner.executions || []).filter(run => run.status === 'done' && run.deliveryVersion !== undefined)
    .map(run => ({ owner, run, pending: owner.stage === 'review' && owner.executions?.at(-1)?.status === 'done' && workReviewExecution(owner)?.resultId === run.resultId })))
    .sort((left, right) => right.run.at - left.run.at);
  if (!references.length && !deliveries.length) return null;

  return <LocalFileDirectory.Provider value={directory}><section className={material.project} aria-label="项目资料与成果">
    <details open={open} onToggle={event => {
      setOpen(event.currentTarget.open);
      disclosure.onToggle(event);
    }}>
      <summary className={material.projectToggle}>
        <WorkIcon name="file" width="14" height="14" />项目资料与成果<WorkIcon name="chevron-right" width="14" height="14" />
      </summary>
      <div className={material.projectBody}>
        {!!references.length && <section aria-label="任务资料">
          <h3 className={material.sectionLabel}>任务资料</h3>
          <ul className={material.list}>{references.map(({ owner, value }) => <li key={JSON.stringify([owner.id, value])} className={material.row}>
            <WorkMaterialLink value={value} openLink={openLink} />
            <button className={`${material.source} ${material.sourceTask}`} type="button" title={owner.title}
              aria-label={`查看来源任务「${owner.title}」`} onClick={event => openTask(owner, event.currentTarget)}>
              <span>{owner.title}</span><WorkIcon name="move" width="14" height="14" />
            </button>
          </li>)}</ul>
        </section>}
        {!!deliveries.length && <section aria-label="交付成果">
          <h3 className={material.sectionLabel}>交付成果</h3>
          <ul className={material.list}>{deliveries.map(({ owner, run, pending }) => <li className={material.delivery} key={run.resultId}>
            <div className={material.projectSummary}>
              <button className={material.source} type="button" title={owner.title}
                aria-label={`查看 ${owner.title} v${run.deliveryVersion}`}
                onClick={() => work.openDelivery(owner.id, run.resultId)}>
                <span>{owner.title}</span>
              </button>
              <span className={material.meta}><span>v{run.deliveryVersion}</span><time dateTime={new Date(run.at).toISOString()}>{deliveryTime.format(run.at)}</time>
                {(owner.acceptedResultId ? owner.acceptedResultId === run.resultId : owner.acceptedDeliveryVersion === run.deliveryVersion)
                  ? <span className={material.deliveryState} data-accepted>已采纳</span>
                  : pending ? <span className={material.deliveryState}>待审阅</span> : null}
              </span>
            </div>
            {!!run.files?.length && <div className={material.deliveryFiles}>{run.files.map(file => <WorkArtifactFile key={file.path} file={file} />)}</div>}
          </li>)}</ul>
        </section>}
      </div>
    </details>
  </section></LocalFileDirectory.Provider>;
}
