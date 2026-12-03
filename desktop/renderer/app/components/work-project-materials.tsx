import { useContext, useId, useState } from 'react';
import { localFileReference } from '../../../shared/local-file';
import type { WorkChatSource, WorkDecision, WorkProjectMaterial, WorkRecordAudit } from '../../../shared/work';
import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import { LocalFileAction } from '../../shared/components/local-file-link';
import type { WorkModel } from '../models/work';
import styles from './work.module.scss';

export function WorkProjectMaterials({ work, project, kind = 'projects', edit, openUrl }: {
  work: WorkModel; project: { id: string; materials?: WorkProjectMaterial[]; recordHistory?: WorkRecordAudit[] };
  kind?: 'projects' | 'items'; edit?: boolean; openUrl: (url: string) => void;
}) {
  const openLocal = useContext(LocalFileAction);
  const materialMenu = useId();
  const task = kind === 'items';
  const [revising, setRevising] = useState<WorkProjectMaterial>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const call = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await operation(); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  const revisions = project.recordHistory?.filter(row => row.field === 'materials' && Array.isArray(row.before) && row.before.length > 0) || [];
  return <section aria-label={task ? '任务资料' : '共享资料'} className={task ? styles.taskMaterials : undefined}>
    {!!project.materials?.length && <h3>{task ? '任务资料' : '共享资料'}</h3>}
    {!!project.materials?.length && <ul>{project.materials.map(row => {
      const actions = edit && <>
        <button type="button" disabled={busy} onClick={() => setRevising(row)}>更正资料</button>
        <button type="button" aria-label={'移除资料 ' + row.title} disabled={busy} onClick={() => void call(async () => {
          await work.workRequest(`${kind}/${project.id}/materials`, 'PATCH', { removeId: row.id, expectedAt: row.at });
          await work.refresh();
        })}>移除</button>
      </>;
      const menuId = materialMenu + row.id;
      return <li key={row.id}>
        <button type="button" disabled={busy} onClick={() => void call(async () => {
          const { url } = await work.workRequest<{ url: string }>(`${kind}/${project.id}/materials?id=${encodeURIComponent(row.id)}`);
          const local = url.startsWith('file:') && localFileReference(url);
          if (local) openLocal?.(local);
          else openUrl(url);
        })}>
          {task && <Icon name="lucide-file-text" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />}
          {row.title}
        </button>
        {task && edit ? <>
          <IconButton label={'资料操作 · ' + row.title} popoverTarget={menuId} aria-haspopup="dialog">
            <Icon name="lucide-ellipsis" width="16" height="16" />
          </IconButton>
          <div id={menuId} role="dialog" aria-label={'资料操作 · ' + row.title} popover="auto"
            className={`${styles.taskPropertyPopover} ${styles.taskActionMenu}`}
            onClick={event => { if ((event.target as HTMLElement).closest('button:enabled')) event.currentTarget.hidePopover(); }}>
            {actions}
          </div>
        </> : actions}
      </li>;
    })}</ul>}
    {!!revisions.length && <details><summary>资料版本记录</summary><ul>{[...revisions].reverse().map((revision, index) => {
      const before = revision.before as WorkProjectMaterial[];
      const after = revision.after as WorkProjectMaterial[];
      return <li key={index}>
        <time>{new Date(revision.at).toLocaleString()}</time> · {revision.actor === 'being' ? 'Being' : '本人'}
        <ul>{before.filter(row => !after?.some(saved => saved.id === row.id && saved.at === row.at)).map(row =>
          <li key={row.id}>{row.title} · {row.source}</li>)}</ul>
      </li>;
    })}</ul></details>}
    {edit && <details open={revising ? true : undefined}><summary>{revising ? '更正资料' : '添加资料'}</summary><form key={revising?.id || 'new'} onSubmit={event => {
      event.preventDefault();
      const form = event.currentTarget, values = new FormData(form);
      void call(async () => {
        await work.workRequest(`${kind}/${project.id}/materials`, 'PATCH', {
          title: values.get('title'), source: values.get('source'), replaceId: revising?.id, expectedAt: revising?.at,
        });
        await work.refresh();
        setRevising(undefined);
        form.reset();
        const disclosure = form.closest('details');
        if (disclosure) disclosure.open = false;
      });
    }}>
      <label>资料名称<input name="title" required defaultValue={revising?.title} /></label>
      <label>原件链接或路径<input name="source" required defaultValue={revising?.source} /></label>
      {revising && <button type="button" onClick={() => setRevising(undefined)}>取消更正</button>}
      <button type="submit" disabled={busy}>保存资料</button>
    </form></details>}
    {error && <p role="alert" className={styles.itemError}>{error}</p>}
  </section>;
}

export function WorkDecisions({ work, kind, record, openUrl, edit = false }: {
  work: WorkModel; kind: 'projects' | 'items'; record: { id: string; decisions?: WorkDecision[] };
  openUrl: (url: string) => void; edit?: boolean;
}) {
  const [revising, setRevising] = useState<WorkDecision>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const decisions = record.decisions || [];
  const superseded = new Set(decisions.map(row => row.revises));
  const task = kind === 'items';
  const show = (row: WorkDecision) => <li key={row.id}>
    <p>{row.text}</p>
    <small>{row.actor === 'being' ? 'Being' : '本人'} · {new Date(row.at).toLocaleString()}</small>
    {row.basis && <p>依据 · {row.basis}</p>}
    {row.source && <button type="button" onClick={() => openUrl(row.source!)}>打开决定来源</button>}
    {edit && !superseded.has(row.id) && (task
      ? <IconButton label="修订决定" onClick={() => setRevising(row)}><Icon name="lucide-pencil" width="16" height="16" /></IconButton>
      : <button type="button" onClick={() => setRevising(row)}>修订决定</button>)}
  </li>;
  return <section aria-label="已确认决定" className={task ? styles.taskDecisions : undefined}>
    {!!decisions.length && <><h3>已确认决定</h3><ul>{decisions.filter(row => !superseded.has(row.id)).map(show)}</ul></>}
    {decisions.some(row => superseded.has(row.id)) && <details><summary>历史决定</summary><ul>{decisions.filter(row => superseded.has(row.id)).map(show)}</ul></details>}
    {edit && <details open={revising ? true : undefined}><summary>{revising ? '修订已确认决定' : '记录已确认决定'}</summary>
      <form key={revising?.id || 'new'} onSubmit={async event => {
        event.preventDefault();
        if (busy) return;
        const form = event.currentTarget, data = new FormData(form);
        setBusy(true); setError('');
        try {
          await work.workRequest(`${kind}/${record.id}/decisions`, 'PATCH', {
            text: data.get('text'), basis: data.get('basis'), source: data.get('source'), revises: revising?.id,
          });
          await work.refresh();
          setRevising(undefined); form.reset();
        } catch (error) { setError((error as Error).message); }
        finally { setBusy(false); }
      }}>
        <label>决定内容<textarea name="text" required defaultValue={revising?.text} /></label>
        <label>决定依据<textarea name="basis" required={Boolean(revising)} /></label>
        <label>来源链接<input name="source" type="url" defaultValue={revising?.source} /></label>
        {revising && <button type="button" onClick={() => setRevising(undefined)}>取消修订</button>}
        <button type="submit" disabled={busy}>保存决定</button>
      </form>
    </details>}
    {error && <p role="alert" className={styles.itemError}>{error}</p>}
  </section>;
}

export function WorkChatSources({ sources, open }: { sources?: WorkChatSource[]; open: (source: WorkChatSource) => void }) {
  if (!sources?.length) return null;
  return sources.length === 1 ? <button type="button" onClick={() => open(sources[0])}>查看原对话消息</button>
    : <details><summary>对话出处（{sources.length}）</summary><ol>
      {sources.map((source, index) => <li key={source.sceneId + ':' + source.seq}>
        <button type="button" onClick={() => open(source)}>查看原对话消息 {index + 1}</button>
      </li>)}
    </ol></details>;
}
