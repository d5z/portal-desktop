import { useId, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from '../../shared/icons/icon';
import { IconButton } from '../../shared/components/icon-button';
import type { WorkItem } from '../../../shared/work';
import type { WorkModel } from '../models/work';
import { workPickerKeys } from './work-task-properties';
import { WorkTaskRow } from './work-task-row';
import styles from './work.module.scss';

export type WorkRelationOption = { id: string; name: string; context?: string };
export function WorkRelationPicker({ label, choices, selected, choose, keepOpen = false, icon, linkActions }: {
  label: string; choices: WorkRelationOption[]; selected?: string[]; choose: (id: string, add: boolean) => Promise<unknown>; keepOpen?: boolean; icon?: IconName;
  linkActions?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');
  const options = choices.filter(row => [row.name, row.context, row.id].some(text => text?.toLowerCase().includes(query.trim().toLowerCase())));
  const clearSearch = () => {
    setQuery('');
    setError('');
  };
  const select = (row: WorkRelationOption, add: boolean) => {
    if (working) return;
    setWorking(row.id); setError('');
    void choose(row.id, add).then(() => {
      if (!keepOpen) ref.current?.hidePopover();
    }).catch(error => setError(error.message)).finally(() => setWorking(''));
  };
  return <>
    {icon ? <IconButton label={label} className={styles.goalIconAction} popoverTarget={id} aria-haspopup="dialog" onClick={clearSearch}>
      <Icon name={icon} width="16" height="16" strokeWidth="1.55" />
    </IconButton> : <button type="button" className={styles.secondaryButton} popoverTarget={id} onClick={clearSearch}>{label}</button>}
    <div id={id} ref={ref} className={linkActions ? `${styles.taskPropertyPopover} ${styles.relationActionPicker}` : styles.taskPropertyPopover}
      role="dialog" aria-label={label} popover="auto" onKeyDown={workPickerKeys} onToggle={event => {
      if (event.newState === 'open') search.current?.focus({ preventScroll: true });
    }}>
      <input ref={search} type="search" aria-label="搜索名称" placeholder="搜索名称" value={query} onChange={event => setQuery(event.target.value)} />
      {linkActions ? <ul className={styles.relationActionRows}>
        {options.map(row => {
          const linked = Boolean(selected?.includes(row.id));
          const action = linked ? '解除关联' : '关联';
          return <li key={row.id}>
            <div><span>{row.name}</span>{row.context && <small>{row.context}</small>}</div>
            <button type="button" aria-label={`${action} · ${row.name}`} aria-disabled={Boolean(working)} aria-busy={working === row.id || undefined}
              onClick={() => select(row, !linked)}>{working === row.id ? '正在保存…' : action}</button>
          </li>;
        })}
      </ul> : options.map(row => <button type="button" key={row.id} disabled={!!working} aria-pressed={selected?.includes(row.id)}
        onClick={() => select(row, !selected?.includes(row.id))}>
        <span>{row.name}</span>{row.context && <small> · {row.context}</small>}{working === row.id && ' · 正在保存…'}
      </button>)}
      {!options.length && (query.trim() ? <div>
        <p className={styles.hint}>没有匹配的名称</p>
        <button type="button" onClick={() => { setQuery(''); search.current?.focus(); }}>清除搜索</button>
      </div> : <p className={styles.hint}>暂无可选项</p>)}
      {error && <p role="alert" className={styles.itemError}>{error}</p>}
    </div>
  </>;
}

type OwnerPreview = { token: string; projectId: string; parentId: string; count: number; blockers: string[];
  previous?: { name: string; rules?: string; materials: string[]; hasDirectory?: boolean }; next?: { name: string; rules?: string; materials: string[]; hasDirectory?: boolean };
  retainsChildRules: string[] };

export function WorkOwnershipPicker({ work, item, moveTo }: { work: WorkModel; item?: WorkItem; moveTo?: string }) {
  const label = moveTo ? '移入已有任务' : '修改主归属';
  const [move, setMove] = useState<{ id: string; preview: OwnerPreview }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const items = work.snapshot?.items || [];
  const excluded = new Set(item ? [item.id] : []);
  if (item) for (const row of excluded) for (const child of items.filter(node => node.parentId === row)) excluded.add(child.id);
  const options = moveTo ? items.filter(row => !row.archived && row.projectId !== moveTo).map(row => ({
    id: row.id, name: row.title, context: work.projects.find(project => project.id === row.projectId)?.name || '独立任务',
  })) : [{ id: '', name: '无归属' },
    ...work.projects.filter(row => !row.archived).map(row => ({ id: 'project:' + row.id, name: row.name, context: '项目 · ' + row.id.slice(-6) })),
    ...items.filter(row => !row.archived && !excluded.has(row.id)).map(row => ({
      id: 'task:' + row.id, name: row.title, context: '上级任务 · ' + (work.projects.find(project => project.id === row.projectId)?.name || '无项目') + ' · ' + row.id.slice(-6),
    }))];
  const preview = async (id: string, parentId: string, projectId: string) => {
    const query = new URLSearchParams({ parentId, projectId });
    const state = await work.workRequest<OwnerPreview>(`items/${id}/ownership?${query}`);
    setMove({ id, preview: state }); setError('');
    queueMicrotask(() => dialog.current?.showModal());
  };
  return <>
    <WorkRelationPicker label={label} choices={options} choose={key => {
      if (moveTo) return preview(key, '', moveTo);
      return preview(item!.id, key.startsWith('task:') ? key.slice(5) : '', key.startsWith('project:') ? key.slice(8) : '');
    }} />
    <dialog ref={dialog} className={styles.itemDialog} aria-label="预览任务归属变更" onCancel={event => { if (busy) event.preventDefault(); }}>
      {move && <div className={`dialog-form ${styles.itemEditor}`}>
        <header className="dialog-heading"><h2>预览任务归属变更</h2></header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>
          <p>{move.preview.count} 项任务受影响 · {move.preview.previous?.name || '无项目'} → {move.preview.next?.name || '无项目'}</p>
          <p>后续执行目录 · {move.preview.next?.hasDirectory ? '新项目有已授权目录' : '新归属没有已授权目录'}。已有运行按原授权访问原环境。</p>
          {move.preview.parentId && <p>新上级 · {items.find(row => row.id === move.preview.parentId)?.title}</p>}
          {move.preview.previous?.rules && <p>原共用规则 · {move.preview.previous.rules}</p>}
          {move.preview.next?.rules && <p>新共用规则 · {move.preview.next.rules}</p>}
          {(move.preview.previous?.materials.length || move.preview.next?.materials.length) ? <p>资料 · {move.preview.previous?.materials.join('、') || '无'} → {move.preview.next?.materials.join('、') || '无'}</p> : null}
          {!!move.preview.retainsChildRules.length && <p>保留原子任务规则范围 · {move.preview.retainsChildRules.join('、')}</p>}
          {!!move.preview.blockers.length && <ul>{move.preview.blockers.map(reason => <li key={reason}>{reason}</li>)}</ul>}
          {error && <p role="alert" className={styles.itemError}>{error} <button type="button" onClick={() =>
            void preview(move.id, move.preview.parentId, move.preview.projectId).catch(error => setError(error.message))}>重新核对</button></p>}
        </div>
        <footer className="dialog-footer"><div className={styles.itemActions}>
          <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>取消</button>
          <button type="button" disabled={busy || move.preview.blockers.length > 0} onClick={() => {
            setBusy(true); setError('');
            const { token, projectId, parentId } = move.preview;
            void work.workRequest(`items/${move.id}/ownership`, 'PATCH', { token, projectId, parentId })
              .then(async () => { await work.refresh(); dialog.current?.close(); })
              .catch(error => setError(error.message)).finally(() => setBusy(false));
          }}>确认移动</button>
        </div></footer>
      </div>}
    </dialog>
  </>;
}

export function WorkTaskTree({ work, items, parentId = '', references = [], open = id => work.select(id), scope, renderRow, revealMatches = false }: {
  work: WorkModel; items: WorkItem[]; parentId?: string; references?: string[]; open?: (id: string) => void; scope?: string;
  renderRow?: (row: WorkItem, nested?: boolean) => ReactNode; revealMatches?: boolean;
}) {
  const [local, setLocal] = useState<string[]>([]);
  const expanded = scope ? work.taskSettingsFor(scope).expanded : local;
  const ids = new Set(items.map(row => row.id));
  const branch = (id: string, seen: string[]) => <ul className={styles.taskList}>{items.filter(row =>
    (row.parentId === id || !id && !ids.has(row.parentId)) && !seen.includes(row.id)).map(row => {
    const count = items.filter(child => child.parentId === row.id).length;
    const shown = revealMatches || expanded.includes(row.id);
    return <li key={row.id} className={styles.taskTreeBranch}>
      <ul className={renderRow ? `${styles.taskList} ${styles.planTaskList}` : styles.taskList}>
        {renderRow ? renderRow(row, Boolean(id)) : <WorkTaskRow item={row} notice={references.includes(row.id) ? '也被此项目引用' : undefined} onClick={() => open(row.id)} />}
      </ul>
      {count > 0 && !revealMatches && <button type="button" className={styles.taskBranchDisclosure} aria-label={`${shown ? '收起' : '展开'} ${count} 项子任务`} aria-expanded={shown} onClick={() => {
        const next = expanded.includes(row.id) ? expanded.filter(id => id !== row.id) : [...expanded, row.id];
        if (scope) work.updateTaskView({ expanded: next }, scope);
        else setLocal(next);
      }}><Icon name={shown ? 'lucide-chevron-down' : 'lucide-chevron-right'} width="14" height="14" />{count} 项子任务</button>}
      {count > 0 && shown && branch(row.id, [...seen, row.id])}
    </li>;
  })}</ul>;
  return branch(parentId, [parentId]);
}
