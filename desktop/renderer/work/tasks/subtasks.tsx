import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useId, useState, type ReactNode } from 'react';
import { workCompletion, type WorkItem } from '../../../shared/work/domain';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import { WorkProgress } from '../components/progress';
import styles from './subtasks.module.scss';

export function WorkSubtasks({
  item,
  tasks,
  work,
  renderRow,
}: {
  item: WorkItem;
  tasks: readonly WorkItem[];
  work: WorkModel;
  renderRow: (task: WorkItem) => ReactNode;
}) {
  const listId = useId();
  const disclosure = work.collapsible('task-subtasks', true);
  const [expanded, setExpanded] = useState(disclosure.defaultOpen);

  function expand(open: boolean) {
    setExpanded(open);
    disclosure.onOpenChange(open);
  }
  return (
    <section
      className={styles.subtasks}
      aria-label={t('subtasks')}
      data-work-subtasks
      data-nested={!!item.parentId || undefined}
    >
      <header className={styles.heading}>
        <h3>
          <button
            className={styles.toggle}
            type="button"
            data-work-subtask-toggle
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => expand(!expanded)}
          >
            <WorkIcon name={expanded ? 'chevron-down' : 'chevron-right'} width="12" height="12" />
            {t('subtasks')}
          </button>
        </h3>
        <WorkProgress completion={workCompletion(tasks)} scope="subtasks" size={20} />
      </header>
      <ul id={listId} hidden={!expanded} className={styles.list} aria-label={t('directSubtasks')}>
        {tasks.map(renderRow)}
      </ul>
    </section>
  );
}

export function WorkParentMove({
  taskTitle,
  parentTitle,
  project,
  busy,
  disabled,
  error,
  cancel,
  confirm,
}: {
  taskTitle: string;
  parentTitle?: string;
  project: string;
  busy: boolean;
  disabled?: boolean;
  error?: string;
  cancel: () => void;
  confirm: () => void;
}) {
  return (
    <div className={styles.review}>
      <dl>
        <dt>{t('moveTask')}</dt>
        <dd>{taskTitle}</dd>
        <dt>{t('newParentTask')}</dt>
        <dd>{parentTitle || t('noParentTask')}</dd>
        <dt>{t('projectAssignment')}</dt>
        <dd>{project}</dd>
      </dl>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <button type="button" autoFocus disabled={busy} onClick={cancel}>
          {commonText('cancel')}
        </button>
        <button type="button" disabled={busy || disabled} onClick={confirm}>
          {parentTitle ? t('confirmMove') : t('removeParent')}
        </button>
      </div>
    </div>
  );
}
