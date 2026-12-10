import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { workCompletion, type WorkItem } from '../../../shared/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import { WorkProgress } from './work-progress';
import styles from './work-subtasks.module.scss';
import workStyles from './work.module.scss';

export function WorkSubtasks({ item, tasks, work, renderRow }: {
  item: WorkItem; tasks: readonly WorkItem[]; work: WorkModel; renderRow: (task: WorkItem) => ReactNode;
}) {
  const listId = useId();
  const errorId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const disclosure = work.collapsible('task-subtasks', true);
  const [expanded, setExpanded] = useState(disclosure.defaultOpen);
  const [draft, setDraft] = useState(work.taskTextDrafts.get(item.id)?.subtask);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const adding = draft !== undefined;
  const hasChildren = tasks.length > 0;
  useLayoutEffect(() => {
    if (adding && expanded) input.current?.focus({ preventScroll: true });
  }, [adding, expanded]);

  function setTitle(title?: string) {
    work.taskTextDrafts.set(item.id, { ...work.taskTextDrafts.get(item.id), subtask: title });
    setDraft(title);
  }
  function expand(open: boolean) {
    setExpanded(open);
    disclosure.onOpenChange(open);
  }
  function exitCreation() {
    setTitle();
    setCreateError('');
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }
  async function create() {
    if (creating || composing.current || !draft?.trim()) return;
    const endpoint = work.endpoint;
    setCreating(true);
    setCreateError('');
    try {
      await work.workRequest('items', 'POST', { title: draft.trim(), projectId: item.projectId, parentId: item.id, executor: item.executor });
      if (work.endpoint === endpoint) {
        setTitle('');
        await work.refresh();
      }
    } catch (error) {
      setCreateError((error as Error).message);
    } finally {
      setCreating(false);
    }
  }
  const addButton = <button ref={trigger} type="button" className={styles.add} title="添加子任务" aria-label="添加子任务"
    onClick={() => {
      expand(true);
      setTitle(draft ?? '');
      requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    }}>
    <WorkIcon name="add" width="14" height="14" />{!hasChildren && '添加子任务'}
  </button>;
  return <section className={styles.subtasks} aria-label={hasChildren ? '子任务' : undefined} data-work-subtasks data-nested={!!item.parentId || undefined}>
    {hasChildren ? <header className={styles.heading}>
      <h3><button className={styles.toggle} type="button" data-work-subtask-toggle aria-expanded={expanded} aria-controls={listId} onClick={() => expand(!expanded)}>
        <WorkIcon name={expanded ? 'chevron-down' : 'chevron-right'} width="12" height="12" />子任务
      </button></h3>
      <WorkProgress completion={workCompletion(tasks)} scope="subtasks" size={20} />
      {addButton}
    </header> : !adding && addButton}
    <div id={listId} hidden={hasChildren && !expanded}>
      {hasChildren && <ul className={styles.list} aria-label="直属子任务">{tasks.map(renderRow)}</ul>}
      {adding && <form className={styles.create} aria-label="新建子任务" onSubmit={event => { event.preventDefault(); void create(); }}
        onKeyDown={event => {
          if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) {
            event.stopPropagation();
            return;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (!creating) exitCreation();
          }
        }}>
        <input ref={input} className={workStyles.textField} aria-label="子任务标题" placeholder="子任务标题" value={draft} readOnly={creating}
          aria-invalid={!!createError || undefined} aria-describedby={createError ? errorId : undefined}
          maxLength={200} onChange={event => setTitle(event.target.value)}
          onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} />
        <button type="submit" disabled={creating || !draft.trim()} title="保存并继续（Enter）">{creating ? '正在添加…' : '添加'}</button>
        <button type="button" disabled={creating} onClick={exitCreation} title="退出（Esc）">退出</button>
        {createError && <p className={workStyles.textFieldError} id={errorId} role="alert">{createError}</p>}
      </form>}
    </div>
  </section>;
}

export function WorkParentMove({ taskTitle, parentTitle, project, busy, disabled, error, cancel, confirm }: {
  taskTitle: string; parentTitle?: string; project: string; busy: boolean; disabled?: boolean; error?: string; cancel: () => void; confirm: () => void;
}) {
  return <div className={styles.review}>
    <dl>
      <dt>移动任务</dt><dd>{taskTitle}</dd>
      <dt>新父任务</dt><dd>{parentTitle || '无父任务'}</dd>
      <dt>项目归属</dt><dd>{project}</dd>
    </dl>
    {error && <p className={styles.error} role="alert">{error}</p>}
    <div className={styles.actions}>
      <button type="button" autoFocus disabled={busy} onClick={cancel}>取消</button>
      <button type="button" disabled={busy || disabled} onClick={confirm}>{parentTitle ? '确认移动' : '解除父级'}</button>
    </div>
  </div>;
}
