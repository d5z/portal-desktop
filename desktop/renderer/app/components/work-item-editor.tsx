import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { workPriorities, type WorkItemFields } from '../../../shared/work';
import { Dialog } from '../../shared/components/dialog';
import { Icon } from '../../shared/icons/icon';
import type { WorkModel } from '../models/work';
import { WorkModelPicker } from './work-model-picker';
import styles from './work.module.scss';

function WorkDraftNote({ label, value, placeholder, change }: {
  label: string; value: string; placeholder?: string; change: (value: string) => void;
}) {
  const [added, setAdded] = useState(false);
  if (!value && !added) return <button type="button" className={styles.goalTextAction} onClick={() => setAdded(true)}>
    <Icon name="lucide-plus" width="14" height="14" />添加{label}
  </button>;
  return <label>{label}<textarea aria-label={label} value={value} rows={2} placeholder={placeholder} autoFocus={added}
    onChange={event => { setAdded(true); change(event.target.value); }} /></label>;
}
const priorities = Object.keys(workPriorities) as WorkItemFields['priority'][];

export function WorkItemEditor({ work, editor }: { work: WorkModel; editor: NonNullable<WorkModel['itemEditor']> }) {
  const editing = editor.fields;
  const items = work.snapshot?.items || [];
  const editedItem = editor.id ? items.find(row => row.id === editor.id) : undefined;
  const workspaceLocked = !!(editedItem?.workspace || editedItem?.runIds.length);
  const editingGoal = work.goalForProject(editing.projectId);
  const editingAgent = work.executorChoices.find(agent => agent.id === editing.executor);
  const titleInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { titleInput.current?.focus(); }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const closeEditor = () => {
    work.itemEditor = undefined;
    work.changed();
  };
  const update = (fields: Partial<WorkItemFields>) => {
    work.itemEditor = { ...editor, fields: { ...editing, ...fields } };
    work.changed();
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    const original = editor.original;
    const changes = Object.fromEntries(Object.entries(editing).filter(([key, value]) =>
      value !== original?.[key as keyof WorkItemFields]));
    try { await work.saveItem(editor.id, changes, editor.expectedVersion); }
    catch (failure) { setError((failure as Error).message); setBusy(false); }
  };
  return <Dialog open onClose={closeEditor} busy={busy} aria-labelledby="work-item-editor-title" className={styles.itemDialog}>
    <form className={`dialog-form ${styles.itemEditor}`} onSubmit={save}>
      <header className="dialog-heading"><h2 id="work-item-editor-title">编辑任务</h2></header>
      <div className={`dialog-body ${styles.itemEditorBody}`} role="region" aria-label="任务字段" tabIndex={0}>
        <label>标题<input ref={titleInput} required maxLength={200} value={editing.title} onChange={event => update({ title: event.target.value })} /></label>
        {editingGoal && <p className={styles.editorGoal}>所属目标 · {editingGoal.title}</p>}
        <textarea aria-label="描述" placeholder="添加描述…" rows={2} value={editing.description}
          onChange={event => update({ description: event.target.value })} />
        <div className={styles.draftNotes}>
          <WorkDraftNote label="规格" value={editing.specification || ''} change={specification => update({ specification })} />
          <WorkDraftNote label="验收标准" placeholder="每行一项" value={editing.acceptanceCriteria?.join('\n') || ''}
            change={value => update({ acceptanceCriteria: value.split('\n') })} />
        </div>
        <div className={styles.itemFields}>
          <label>项目<select aria-label="项目" value={editing.projectId}
            disabled={workspaceLocked || !!editing.parentId} onChange={event => update({ projectId: event.target.value })}>
            <option value="">未分配项目</option>{work.projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
          <label>工作区<select aria-label="工作区" value={editing.isolated ? 'isolated' : 'shared'} disabled={workspaceLocked}
            onChange={event => update({ isolated: event.target.value === 'isolated' })}>
            <option value="shared">共享项目目录</option><option value="isolated">独立 Git 工作树</option></select>
            {editing.isolated && <small>从项目当前提交开始，执行和审核共用此分支。</small>}</label>
          <label>执行器<select aria-label="执行器" value={editing.executor && !editingAgent ? '__unavailable' : editing.executor} onChange={event => update({ executor: event.target.value, modelSelection: null })}>
            {editing.executor && !editingAgent && <option value="__unavailable" disabled hidden>当前执行器不可用</option>}
            <option value="">{editing.projectId ? '使用项目默认执行器' : '未分配'}</option>{work.executorChoices.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label>
          {editingAgent?.capabilities?.models && <label>模型
            <WorkModelPicker key={editing.executor} endpoint={work.endpoint} executor={editing.executor} value={editing.modelSelection}
              disabled={busy} onChange={modelSelection => update({ modelSelection })} />
          </label>}
        </div>
        <div className={styles.itemFields}>
          <label>优先级<select value={editing.priority} onChange={event => update({ priority: event.target.value as WorkItemFields['priority'] })}>
            {priorities.map(priority => <option key={priority} value={priority}>{workPriorities[priority]}</option>)}</select></label>
          <label>截止日期<input type="date" value={editing.dueDate} onChange={event => update({ dueDate: event.target.value })} /></label>
          <label>父任务<select value={editing.parentId} onChange={event => update({ parentId: event.target.value })}>
            <option value="">无</option>{items.filter(row => row.id !== editor.id && row.projectId === editing.projectId).map(row => <option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
        </div>
      </div>
      <footer className="dialog-footer">
        {error && <p role="alert" className={styles.itemError}>{error}</p>}
        <div className={styles.itemActions}>
          <button type="button" className={styles.secondaryButton} onClick={closeEditor} disabled={busy}>取消</button>
          <button type="submit" className={styles.primaryButton} disabled={busy || !editing.title.trim()}>
            保存修改
          </button>
        </div>
      </footer>
    </form>
  </Dialog>;
}
