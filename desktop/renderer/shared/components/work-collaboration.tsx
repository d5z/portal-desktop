import { useEffect, useState } from 'react';
import type { WorkCollaboration } from '../../../shared/work-collaboration';

export async function collaborationRequest<T>(origin: string, endpoint: string, suffix: string, input?: object): Promise<T> {
  const response = await fetch(`${origin}/api/work/collaboration${suffix}`, {
    method: input ? 'POST' : 'GET',
    headers: { 'X-Being-Endpoint': endpoint, ...(input && { 'Content-Type': 'application/json' }) },
    body: input && JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '暂时无法读取协作记录。');
  return result;
}

const statusLabels = {
  suggested: '', saved: '已保存', rejected: '已拒绝', conflict: '请核对原记录', failed: '暂未保存', undone: '已撤销',
};

export function WorkCollaborationReceipt({ initial, endpoint, origin, taskId, openTask, openSource }: {
  initial: WorkCollaboration; endpoint: string; origin: string; taskId?: string; openTask?: (id: string) => void;
  openSource?: (source: WorkCollaboration['source']) => void;
}) {
  const [group, setGroup] = useState(initial);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setGroup(previous => initial.version >= previous.version ? initial : previous);
    setSelected(previous => previous.filter(id => initial.entries.some(entry => entry.id === id && ['suggested', 'failed'].includes(entry.status))));
  }, [initial]);
  const apply = async (action: 'save' | 'reject' | 'undo', entries: string[]) => {
    setBusy(true); setError('');
    const suffix = '/' + group.id + (origin === 'beings://chat' ? '?scene=' + encodeURIComponent(group.source.sceneId) : '');
    const update = (next: WorkCollaboration) => {
      setGroup(next);
      setSelected(previous => previous.filter(id => next.entries.some(entry => entry.id === id && ['suggested', 'failed'].includes(entry.status))));
    };
    try {
      update(await collaborationRequest<WorkCollaboration>(origin, endpoint, suffix, { action, entries, version: group.version }));
    } catch (failure) {
      const actual = await collaborationRequest<WorkCollaboration>(origin, endpoint, suffix).catch(() => undefined);
      if (actual) update(actual);
      const target = action === 'save' ? 'saved' : action === 'reject' ? 'rejected' : 'undone';
      if (!actual) setError('保存结果待核对。已保留选择，可重新核对这份建议。');
      else if (!entries.every(id => actual.entries.some(entry => entry.id === id && entry.status === target)))
        setError((failure as Error).message);
    } finally { setBusy(false); }
  };
  const entries = group.entries.filter(entry => !taskId || entry.change.taskId === taskId || entry.change.kind === 'create-task' && entry.saved?.value === taskId);
  if (!entries.length) return null;
  return <section className="work-collaboration-receipt" aria-label={group.kind === 'proposal' ? '规划建议' : '整理记录'}>
    <p>{group.kind === 'proposal' ? '建议变更' : '整理记录'} {openSource && <button type="button" onClick={() => openSource(group.source)}>查看原消息</button>}</p>
    <ul>
      {entries.map(entry => {
        const { change } = entry;
        const title = change.kind === 'create-task' ? '新增任务 · ' + change.title : change.kind === 'tag' ? '添加标签 ' + change.name
          : change.kind === 'material' ? '补充资料 ' + change.title : change.kind === 'goal' ? '关联目标' : '移动任务';
        const canSelect = group.kind === 'proposal' && !taskId && ['suggested', 'failed'].includes(entry.status);
        return <li key={entry.id}>
          {canSelect ? <label><input type="checkbox" checked={selected.includes(entry.id)} disabled={busy} onChange={event => {
            setSelected(previous => event.target.checked ? [...previous, entry.id] : previous.filter(id => id !== entry.id));
          }} />{title}</label> : <span>{title}</span>}
          {entry.saved && openTask && <> · <button type="button" onClick={() => { const id = change.taskId || entry.saved?.value; if (id) openTask(id); }}>{entry.saved.title}</button></>}
          {statusLabels[entry.status] && <> · {statusLabels[entry.status]}</>}
          <details><summary>查看依据</summary>{change.kind === 'create-task' && change.description && <p>{change.description}</p>}<p>{entry.reason} · {entry.basis}</p>
            {entry.requires.length > 0 && <p>需要先保存第 {entry.requires.join('、')} 项</p>}</details>
          {canSelect && <button type="button" disabled={busy} onClick={() => void apply('reject', [entry.id])}>拒绝此项</button>}
          {group.kind === 'organization' && entry.status === 'saved' && entry.saved?.added &&
            <button type="button" disabled={busy} onClick={() => void apply('undo', [entry.id])}>撤销此项</button>}
          {entry.error && <p role="status">{entry.error}</p>}
        </li>;
      })}
    </ul>
    {selected.length > 0 && <button type="button" disabled={busy} onClick={() => void apply('save', selected)}>保存选中（{selected.length}）</button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function TaskCollaboration({ endpoint, taskId, openSource }: {
  endpoint: string; taskId: string; openSource: (source: WorkCollaboration['source']) => void;
}) {
  const [groups, setGroups] = useState<WorkCollaboration[]>([]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setGroups([]);
    const read = () => void collaborationRequest<WorkCollaboration[]>('beings://desktop', endpoint, '?task=' + encodeURIComponent(taskId))
      .then(result => { if (active) setGroups(result); }, () => {});
    const refresh = () => { clearTimeout(timer); timer = setTimeout(read, 70); };
    read();
    window.addEventListener('beings:work-changed', refresh);
    return () => { active = false; clearTimeout(timer); window.removeEventListener('beings:work-changed', refresh); };
  }, [endpoint, taskId]);
  if (!groups.some(group => group.kind === 'organization')) return null;
  return <details><summary>Being 的整理记录</summary>
    {groups.filter(group => group.kind === 'organization').map(group => <WorkCollaborationReceipt key={group.id}
      initial={group} taskId={taskId} endpoint={endpoint} origin="beings://desktop" openSource={openSource} />)}
  </details>;
}

export function ChatCollaboration({ endpoint, sceneId, id, openTask }: {
  endpoint: string; sceneId: string; id: string; openTask?: (id: string) => void;
}) {
  const [record, setRecord] = useState<WorkCollaboration>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setRecord(undefined); setFailed(false);
    const read = () => void collaborationRequest<WorkCollaboration>('beings://chat', endpoint,
      '/' + id + '?scene=' + encodeURIComponent(sceneId)).then(result => { if (active) { setRecord(result); setFailed(false); } },
      () => { if (active) setFailed(true); });
    const refresh = () => { clearTimeout(timer); timer = setTimeout(read, 70); };
    read();
    window.addEventListener('beings:work-changed', refresh);
    return () => { active = false; clearTimeout(timer); window.removeEventListener('beings:work-changed', refresh); };
  }, [endpoint, sceneId, id]);
  if (failed) return <p role="status">这份建议暂时无法读取。</p>;
  return record ? <WorkCollaborationReceipt initial={record} endpoint={endpoint} origin="beings://chat" openTask={openTask} /> : null;
}
