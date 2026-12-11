import { useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { workStages, type WorkItem } from '../../../shared/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import type { TaskDetailSection, TaskTextField, WorkModel } from '../models/work';
import { WorkChoiceList, WorkPopover } from './work-picker';
import { WorkMaterialEditor } from './work-artifacts';
import { WorkCompletion } from './work-stage-mark';
import { WorkButton } from './work-button';
import styles from './work-item-details.module.scss';
import workStyles from './work.module.scss';

export function revealWorkTaskSection(work: WorkModel, section: TaskDetailSection, focus = 'summary, h3 button') {
  const view = work.viewKey;
  work.setTaskDetailSection(section);
  requestAnimationFrame(() => {
    if (work.viewKey !== view) return;
    const region = document.querySelector<HTMLElement>(`#work-item-details [data-task-section="${section}"]`);
    const history = region?.closest<HTMLDetailsElement>('[data-task-history]');
    if (history) history.open = true;
    region?.scrollIntoView({ block: 'nearest' });
    region?.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
  });
}

export function canCompleteTask(item: WorkItem) {
  return !['done', 'cancelled', 'review', 'blocked'].includes(item.stage) && !item.runIds.length &&
    !item.questions?.some(question => question.status === 'open');
}

export function WorkTaskDocument({ item, work, onPlace, complete, busy, properties, decision, actions }: {
  item: WorkItem; work: WorkModel; onPlace: (target: PlaceTarget) => void; complete: () => void; busy: boolean;
  properties?: ReactNode; decision?: ReactNode; actions?: ReactNode;
}) {
  const canComplete = canCompleteTask(item);
  return <div className={styles.document}>
    <header className={styles.documentHeader}>
      <WorkCompletion stage={item.stage} className={styles.completion}
        label={canComplete ? '标记完成' : workStages[item.stage]}
        action={canComplete ? { disabled: busy, onClick: complete } : undefined} />
      <TaskDocumentField item={item} work={work} field="title" busy={busy} />
      {properties}
    </header>
    {decision}
    <TaskDocumentField item={item} work={work} field="description" busy={busy} onPlace={onPlace} />
    {actions}
  </div>;
}

function TaskDocumentField({ item, work, field, busy, onPlace }: {
  item: WorkItem; work: WorkModel; field: TaskTextField; busy: boolean; onPlace?: (target: PlaceTarget) => void;
}) {
  const title = field === 'title';
  const label = title ? '标题' : '说明';
  const errorId = useId();
  const draft = work.taskTextDrafts.get(item.id)?.[field];
  const editing = !!draft?.editing;
  const input = useRef<HTMLTextAreaElement>(null);
  const reading = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const focusOnClose = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [longDescription, setLongDescription] = useState(false);
  const descriptionDisclosure = work.collapsible('task-description');
  const [expanded, setExpanded] = useState(descriptionDisclosure.defaultOpen);
  useLayoutEffect(() => {
    const content = reading.current?.firstElementChild;
    if (!content) return;
    const measure = () => setLongDescription(content.getBoundingClientRect().height > 200);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(content);
    return () => observer.disconnect();
  }, [title, editing, item.description]);
  function showDescription(open: boolean) {
    setExpanded(open);
    descriptionDisclosure.onOpenChange(open);
  }

  function setDraft(next: typeof draft) {
    work.taskTextDrafts.set(item.id, { ...work.taskTextDrafts.get(item.id), [field]: next });
    work.changed();
  }

  function edit() {
    setError('');
    setDraft(draft ? { ...draft, editing: true } : { value: item[field], original: item[field], version: item.planHistory?.at(-1)?.version || 1, editing: true });
    requestAnimationFrame(() => input.current?.focus());
  }

  function close(keep: boolean) {
    focusOnClose.current = true;
    setError('');
    setDraft(keep && draft && draft.value !== draft.original ? { ...draft, editing: false } : undefined);
  }

  useLayoutEffect(() => {
    if (editing) return;
    if (focusOnClose.current) {
      focusOnClose.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [editing]);

  async function save(event?: FormEvent) {
    event?.preventDefault();
    if (!draft || saving || busy || (title && !draft.value.trim())) return;
    if (draft.value === draft.original) { close(false); return; }
    const endpoint = work.endpoint;
    setSaving(true);
    setError('');
    try {
      await work.updateTaskFields(item, { [field]: draft.value }, draft.version);
      if (endpoint === work.endpoint && work.taskTextDrafts.get(item.id)?.[field] === draft) close(false);
    } catch (failure) {
      if (endpoint !== work.endpoint) return;
      setError((failure as Error).message);
      await work.refresh();
    } finally {
      setSaving(false);
    }
  }

  if (editing && draft) return <form className={styles.documentEditor} data-field={field} onSubmit={save}>
    <textarea ref={input} className={title ? workStyles.inlineTitleField : workStyles.textField} aria-label={label} data-task-text={field}
      rows={1} maxLength={title ? 200 : undefined} aria-invalid={!!error || undefined} aria-describedby={error ? errorId : undefined}
      aria-busy={saving || undefined}
      value={draft.value} placeholder={title ? '任务标题' : '添加说明…'} readOnly={saving}
      onChange={event => setDraft({ ...draft, value: event.target.value })}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.stopPropagation();
          event.preventDefault();
          if (!saving) close(true);
        }
        if (event.key === 'Enter' && title) {
          event.preventDefault();
          void save();
        }
      }} />
    {error && <p role="alert" className={workStyles.textFieldError} id={errorId}>{error}</p>}
    <div className={styles.documentEditorActions}>
      {error && item[field] !== draft.original && <button type="button" onClick={() => {
        setError('');
        setDraft({ value: item[field], original: item[field], version: item.planHistory?.at(-1)?.version || 1, editing: true });
        input.current?.focus();
      }}>载入最新{label}</button>}
      <WorkButton disabled={saving} onClick={() => close(true)}>取消</WorkButton>
      <WorkButton type="submit" variant="secondary" icon="edit" pending={saving} disabled={busy || (title && !draft.value.trim())}
        disabledReason={title && !draft.value.trim() ? '请输入任务标题' : undefined}>保存{label}</WorkButton>
    </div>
  </form>;

  if (title) return <h2 className={styles.documentTitle}>
    <button ref={trigger} type="button" data-task-text="title" title={draft ? '继续编辑标题草稿' : '编辑任务标题'} onClick={edit}>
      <span>{item.title}</span><WorkIcon name="edit" width="14" height="14" />
    </button>
  </h2>;

  return item.description ? <section className={styles.documentBody} aria-label="任务说明" data-task-text="description" tabIndex={-1}>
    <div ref={reading} id={errorId + '-reading'} className={styles.descriptionReading} data-collapsed={longDescription && !expanded || undefined}
      onFocusCapture={() => { if (longDescription && !expanded) showDescription(true); }}>
      <ChatMessageMarkdown className={styles.documentText} content={item.description} onPlace={onPlace} />
    </div>
    <div className={styles.readingActions}>
      {longDescription && <button type="button" className={styles.textAction} aria-controls={errorId + '-reading'} aria-expanded={expanded}
        onClick={() => showDescription(!expanded)}>{expanded ? '收起说明' : '展开说明'}</button>}
      <button ref={trigger} type="button" className={styles.textAction} onClick={edit}>
        <WorkIcon name="edit" width="14" height="14" />{draft ? '继续编辑说明' : '编辑说明'}
      </button>
    </div>
  </section> : <button ref={trigger} className={styles.textAction} type="button" data-task-text="description" onClick={edit}>
    <WorkIcon name="add" width="14" height="14" />{draft ? '继续编辑说明' : '添加说明'}
  </button>;
}

const addOptions = [
  { value: 'requirements', label: '添加要求', icon: <WorkIcon name="edit" width="14" height="14" /> },
  { value: 'materials', label: '添加资料', icon: <WorkIcon name="file" width="14" height="14" /> },
] as const;

export function WorkTaskAdd({ item, work, addRequirements, canAddRequirements }: {
  item: WorkItem; work: WorkModel; addRequirements: () => void; canAddRequirements: boolean;
}) {
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [addingMaterials, setAddingMaterials] = useState(false);
  const close = () => {
    document.getElementById(panelId)?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  };
  return <>
    <WorkButton ref={trigger} icon="add" popoverTarget={panelId}
      aria-haspopup="dialog" aria-expanded={open}>
      添加
      <WorkIcon name="chevron-down" width="12" height="12" />
    </WorkButton>
    <WorkPopover id={panelId} label="添加到任务" onOpenChange={visible => {
      setOpen(visible);
      if (!visible) setAddingMaterials(false);
    }}>
      {open && (addingMaterials ? <WorkMaterialEditor item={item} work={work} close={close} back={() => setAddingMaterials(false)} /> :
        <WorkChoiceList label="添加到任务" options={addOptions.filter(option =>
          option.value === 'materials' || canAddRequirements)} onSelect={choice => {
          if (choice === 'materials') setAddingMaterials(true);
          else {
            close();
            addRequirements();
          }
        }} />)}
    </WorkPopover>
  </>;
}
