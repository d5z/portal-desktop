import { thingsCopy } from '../../shared/lib/things-copy';
import { useEffect, useState } from 'react';
import type { WorkPreviewContent, WorkRecordPreview } from '../../../shared/work-conversation';
import { Markdown } from '../../shared/components/markdown';
import { LocalFileLink } from '../../shared/components/local-file-link';
import { Dialog } from '../../shared/components/dialog';
import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import type { PlaceTarget } from '../../shared/lib/navigation';
import styles from '../../shared/components/work-plan.module.scss';

const names = { task: '任务', goal: '目标', project: '项目' } as const;
const states = { active: '进行中', done: '已完成', cancelled: '已取消', archived: '已归档' } as const;

export function WorkTaskPreview({ id, endpoint, sceneId, initialVersion, close, openWork, openRelated, draft }: {
  id: string; endpoint: string; sceneId: string; initialVersion?: string; close: () => void;
  openWork: (version?: string) => void; openRelated: (target: PlaceTarget) => void; draft: (record: WorkRecordPreview) => void;
}) {
  const [record, setRecord] = useState<WorkRecordPreview>();
  const [version, setVersion] = useState(initialVersion || '');
  const [content, setContent] = useState<WorkPreviewContent>();
  const [error, setError] = useState('');
  const [versionError, setVersionError] = useState('');
  const params = new URLSearchParams({ scene: sceneId, id }).toString();

  useEffect(() => {
    const controller = new AbortController();
    let revision = 0;
    const read = async () => {
      const current = ++revision;
      try {
        const response = await fetch('beings://chat/api/work/preview?' + params,
          { headers: { 'X-Being-Endpoint': endpoint }, signal: controller.signal });
        const value = await response.json();
        if (!response.ok) throw new Error(value.error || '暂时无法读取原工作记录。');
        if (!controller.signal.aborted && revision === current) { setRecord(value); setError(''); }
      } catch (failure) {
        if (!controller.signal.aborted && revision === current) { setRecord(undefined); setError((failure as Error).message === 'Failed to fetch'
          ? '连接不可用，暂时无法读取原工作记录。' : (failure as Error).message); }
      }
    };
    void read();
    window.addEventListener('beings:work-changed', read);
    return () => { controller.abort(); window.removeEventListener('beings:work-changed', read); };
  }, [endpoint, params]);

  useEffect(() => {
    if (!version) return;
    const controller = new AbortController();
    let revision = 0;
    setContent(undefined); setVersionError('');
    const read = async () => {
      const current = ++revision;
      try {
        const response = await fetch('beings://chat/api/work/preview?' + params + '&version=' + encodeURIComponent(version),
          { headers: { 'X-Being-Endpoint': endpoint }, signal: controller.signal });
        const value = await response.json();
        if (!response.ok) throw new Error(value.error || '暂时无法读取这个版本。');
        if (!controller.signal.aborted && current === revision) { setContent(value); setVersionError(''); }
      } catch (failure) {
        if (!controller.signal.aborted && current === revision) { setContent(undefined); setVersionError((failure as Error).message); }
      }
    };
    void read();
    window.addEventListener('beings:work-changed', read);
    return () => { controller.abort(); window.removeEventListener('beings:work-changed', read); };
  }, [endpoint, params, version]);

  return <Dialog open onClose={close} dismissOnBackdrop className={styles.preview} aria-label={record ? names[record.kind] + '小窗' : '工作小窗'}>
    <header>
      {record && <div><h2>{record.title}</h2><small>{names[record.kind]} · {record.phase || states[record.state]}</small></div>}
      <IconButton label="关闭工作小窗" onClick={close}><Icon name="chat-close" width="16" height="16" /></IconButton>
    </header>
    {error ? <p role="alert">{error}</p> : record ? <>
      {record.description && <p>{record.description}</p>}
      {!!record.related.length && <div className={styles.previewRelations}>{record.related.map(row =>
        <button type="button" key={row.id} onClick={() => openRelated({ view: 'work', id: row.id })}>{row.title}</button>)}</div>}
      {!!record.deliveries?.length && <section className={styles.previewReview}>
        <h3>成果</h3>
        {record.deliveries.map(row => {
          const latest = row.versions.at(-1);
          const visible = row.versions.filter(value => value.adopted || value.id === latest?.id || value.id === version);
          const history = row.versions.filter(value => !visible.includes(value));
          const renderVersion = (value: typeof row.versions[number]) => <li key={value.id}>
            <button type="button" aria-pressed={version === value.id} onClick={() => {
              setContent(undefined);
              setVersionError('');
              setVersion(version === value.id ? '' : value.id);
            }}>v{value.number} · {value.adopted ? '当前采用' : value.id !== latest?.id ? '历史版本' : value.staged ? '阶段候选' : '候选'}</button>
          </li>;
          return <div key={row.id}>
            <strong>{row.name}</strong>
            {visible.length ? <ul className={styles.previewVersions}>{visible.slice().reverse().map(renderVersion)}</ul> : <span> · 未交回</span>}
            {!!history.length && <details><summary>历史版本</summary><ul className={styles.previewVersions}>{history.slice().reverse().map(renderVersion)}</ul></details>}
          </div>;
        })}
        {version && (versionError ? <p role="alert">{versionError}</p> : content ? <div className={styles.receiptText}>
          {content.kind === 'text' ? <Markdown content={content.text} /> : content.kind === 'file' ?
            <LocalFileLink path={content.file.path}>{content.file.name}</LocalFileLink> :
            <Markdown content={content.url} />}
          <button type="button" onClick={() => openWork(version)}>{thingsCopy.reviewVersion}</button>
        </div> : <p role="status">正在读取成果版本…</p>)}
      </section>}
      <footer className={styles.followUp}>
        <button type="button" onClick={() => draft(record)}><Icon name="lucide-message-circle" width="15" height="15" />引用到对话草稿</button>
        <button type="button" className={styles.sendFollowUp} onClick={() => openWork()}>{thingsCopy.open}</button>
      </footer>
    </> : <p role="status">正在读取原工作记录…</p>}
  </Dialog>;
}
