import { useEffect, useState } from 'react';
import type { WorkDeliveryFile, WorkExecutionVersion, WorkFileDiff, WorkItem } from '../../../shared/work';
import { LocalFileLink } from '../../shared/components/local-file-link';
import type { WorkModel } from '../models/work';
import styles from './work.module.scss';

export function WorkFileHistory({ work, item, directory }: { work: WorkModel; item: WorkItem; directory?: string }) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState('');
  const files = new Map<string, WorkExecutionVersion[]>();
  for (const run of item.executions || []) {
    for (const file of run.files || []) {
      if (!files.has(file.source)) files.set(file.source, []);
      files.get(file.source)!.push(run);
    }
  }
  const selected = files.has(source) ? source : files.keys().next().value;
  if (!selected) return null;
  const prefix = directory?.replace(/[/\\]+$/, '').replaceAll('\\', '/') + '/';
  return <details className={styles.fileHistory} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>文件版本 <small>{files.size} 个文件</small></summary>
    {open && <><label>交付文件<select value={selected} onChange={event => setSource(event.target.value)}>
      {[...files.keys()].map(path => <option key={path} value={path}>{path.replaceAll('\\', '/').startsWith(prefix) ? path.replaceAll('\\', '/').slice(prefix.length) : path}</option>)}
    </select></label>
    <FileVersions key={selected} work={work} id={item.id} source={selected} runs={files.get(selected)!} /></>}
  </details>;
}

function FileVersions({ work, id, source, runs }: { work: WorkModel; id: string; source: string; runs: WorkExecutionVersion[] }) {
  const [version, setVersion] = useState('');
  const [base, setBase] = useState<string>();
  const current = runs.find(run => run.resultId === version) || runs.at(-1)!;
  const earlier = runs.slice(0, runs.indexOf(current));
  const from = base === '' ? undefined : earlier.find(run => run.resultId === base) || earlier.at(-1);
  const file = current.files!.find(row => row.source === source)!;
  return <>
    <div className={styles.fileCompareControls}>
      <label>比较基准<select value={from?.resultId || ''} onChange={event => setBase(event.target.value)}>
        <option value="">空白文件</option>
        {earlier.map(run => <option key={run.resultId} value={run.resultId}>v{run.deliveryVersion}</option>)}
      </select></label>
      <label>查看版本<select value={current.resultId} onChange={event => { setVersion(event.target.value); setBase(undefined); }}>
        {runs.map(run => <option key={run.resultId} value={run.resultId}>v{run.deliveryVersion}</option>)}
      </select></label>
    </div>
    <VersionDiff key={JSON.stringify([from?.resultId, current.resultId])} work={work} id={id} file={file} run={current} from={from} />
  </>;
}

function VersionDiff({ work, id, file, run, from }: {
  work: WorkModel; id: string; file: WorkDeliveryFile; run: WorkExecutionVersion; from?: WorkExecutionVersion;
}) {
  const [diff, setDiff] = useState<WorkFileDiff>();
  const [error, setError] = useState('');
  const [copyPath, setCopyPath] = useState('');
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const { resultId } = run;
  const { source } = file;
  const fromId = from?.resultId || null;
  useEffect(() => {
    let current = true;
    void work.workRequest<WorkFileDiff>('items/' + id + '/file-diff', 'POST', { source, resultId, from: fromId })
      .then(reply => { if (current) setDiff(reply); }, failure => { if (current) setError(failure.message); });
    return () => { current = false; };
  }, [work, id, resultId, fromId, source]);
  const copy = async () => {
    setSaving(true);
    setError('');
    try {
      const reply = await work.workRequest<{ path: string }>('items/' + id + '/file-copy', 'POST', { source, resultId });
      setCopyPath(reply.path);
    } catch (failure) { setError((failure as Error).message); }
    finally { setSaving(false); }
  };
  return <div className={styles.fileDiff}>
    <div className={styles.fileDiffActions}>
      <LocalFileLink path={file.path}>打开 v{run.deliveryVersion}</LocalFileLink>
      {from && <LocalFileLink path={from.files!.find(row => row.source === source)!.path}>打开 v{from.deliveryVersion}</LocalFileLink>}
      <button type="button" disabled={saving || !!copyPath} onClick={() => void copy()}>另存此版到项目</button>
    </div>
    {copyPath && <p role="status">已另存为 <LocalFileLink path={copyPath}>{copyPath.split(/[/\\]/).at(-1)}</LocalFileLink></p>}
    {error && <p role="alert">{error}</p>}
    {diff && 'lines' in diff ? <>
      <p>新增 {diff.added} 行 · 删除 {diff.removed} 行</p>
      {!!diff.lines.length && <pre aria-label="文件差异" tabIndex={0}>{(expanded ? diff.lines : diff.lines.slice(0, 300)).map((line, index) =>
        <span key={index} data-change={line[0]}>{line}</span>)}</pre>}
      {diff.lines.length > 300 && !expanded && <button type="button" onClick={() => setExpanded(true)}>显示全部 {diff.lines.length} 行</button>}
    </> : <p role="status">{diff && 'message' in diff ? diff.message : !error && '正在读取文件差异…'}</p>}
  </div>;
}
