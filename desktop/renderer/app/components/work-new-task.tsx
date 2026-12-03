import { useLayoutEffect, useRef } from 'react';
import { Dialog } from '../../shared/components/dialog';
import { Icon } from '../../shared/icons/icon';
import type { AppModel } from '../models/app';
import { SplitChatToggle } from './navigation';
import styles from './work.module.scss';

export function WorkNewTask({ app }: { app: AppModel }) {
  const work = app.work;
  const draft = work.quickTask;
  const title = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (draft?.open) title.current?.focus(); }, [draft?.open]);
  if (!draft?.open) return null;
  const locked = Boolean(draft.busy || draft.creationId);
  const scope = draft.scope;
  const choices = scope?.kind === 'projectId' ? work.projects.map(row => ({ id: row.id, name: row.name, archived: row.archived }))
    : scope?.kind === 'goalId' ? work.goals.map(row => ({ id: row.id, name: row.title, archived: row.archived }))
      : work.snapshot?.items?.map(row => ({ id: row.id, name: row.title, archived: row.archived })) || [];
  return <Dialog open onClose={() => work.closeQuickTask()} busy={Boolean(draft.busy)} className={`${styles.itemDialog} ${styles.quickTaskDialog}`}
    aria-labelledby="work-new-task-title">
    <form className={`dialog-form ${styles.itemEditor}`} onSubmit={event => {
      event.preventDefault();
      void work.submitQuickTask();
    }}>
      <header className={`dialog-heading ${styles.quickTaskHeading}`}>
        <h2 id="work-new-task-title">New Task</h2>
        <SplitChatToggle id="work-create-toggle-being" subject="Being" icon="rail-chat"
          expanded={app.chatSplitOpen} onToggle={app.toggleChatSplit} />
      </header>
      <div className={`dialog-body ${styles.itemEditorBody}`}>
        <input ref={title} required maxLength={200} aria-label="Task title" placeholder="Task title" autoFocus
          readOnly={locked} value={draft.title}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
          }}
          onChange={event => work.updateQuickTask({ title: event.target.value })} />
        {draft.showDescription ? <label>说明（可选）
          <textarea rows={4} readOnly={locked} value={draft.description}
            onChange={event => work.updateQuickTask({ description: event.target.value })} />
        </label> : <button type="button" className={styles.quickDescription} disabled={locked}
          onClick={() => work.updateQuickTask({ showDescription: true })}>
          <Icon name="chat-plus" width="15" height="15" />Add description
        </button>}
        {draft.phaseId !== undefined && <label>预填阶段
          <select aria-label="预填阶段" value={draft.phaseId} disabled={locked} onChange={event => work.updateQuickTask({
            phaseId: event.target.value === '__default' ? undefined : event.target.value,
          })}>
            <option value="__default">不预填，使用默认阶段</option>
            <option value="">无阶段</option>
            {work.snapshot?.taskSettings?.phases.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>}
        {scope && <label>{scope.kind === 'projectId' ? '归属项目' : scope.kind === 'parentId' ? '上级任务' : '关联目标'}
          <select aria-label={scope.kind === 'projectId' ? '归属项目' : scope.kind === 'parentId' ? '上级任务' : '关联目标'}
            value={scope.id} disabled={locked} onChange={event => work.updateQuickTask({ scope: { ...scope, id: event.target.value } })}>
            <option value="">不预填关系</option>
            {choices.filter(row => !row.archived).map(row => <option key={row.id} value={row.id}>{row.name} · {row.id.slice(-6)}</option>)}
          </select>
        </label>}
      </div>
      <footer className="dialog-footer">
        {draft.error && <p role="alert" className={styles.itemError}>{draft.error}</p>}
        <div className={styles.itemActions}>
          <button type="button" className={styles.secondaryButton} onClick={() => work.closeQuickTask()} disabled={Boolean(draft.busy)}>Cancel</button>
          <button type="submit" className={styles.primaryButton} disabled={Boolean(draft.busy) || !draft.title.trim()}>
            {draft.busy === 'saving' ? '正在保存…' : draft.busy === 'checking' ? '正在查证…' : draft.retryConfirmed ? '重试原提交' : draft.creationId ? '查证原任务' : 'Create Task'}
          </button>
        </div>
      </footer>
    </form>
  </Dialog>;
}
