import { useEffect, useId, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react';
import type { WorkResponsibility } from '../../../shared/work';
import { IconButton } from '../../shared/components/icon-button';
import { Icon, type IconName } from '../../shared/icons/icon';
import { workPickerKeys, workPropertyText, AssigneeChoices } from './work-task-properties';
import { WorkStageMark } from './work-stage-mark';
import styles from './work.module.scss';

export const workRecordLabels = { active: '开放', done: '完成', cancelled: '取消', archived: '已归档' };

export function WorkRecordListRow({ icon, title, detail, meta, status, state, onOpen, description }: {
  icon: IconName; title: string; detail?: ReactNode; meta?: ReactNode; status: string; state: keyof typeof workRecordLabels; onOpen: () => void;
  description?: string;
}) {
  return <li>
    <button type="button" className={styles.recordListRow} aria-description={description} onClick={onOpen}>
      <Icon name={icon} width="16" height="16" strokeWidth="1.55" />
      <span className={styles.recordListName}><strong title={title}>{title}</strong>{detail}</span>
      {meta && <span className={styles.recordListMeta}>{meta}</span>}
      <span className={styles.recordListStatus}>
        <WorkStageMark stage={state === 'active' ? 'in_progress' : state === 'archived' ? 'cancelled' : state} />
        {status}
      </span>
    </button>
  </li>;
}

export function WorkRecordSearch(props: ComponentProps<'input'>) {
  return <label className={styles.searchField}>
    <Icon name="lucide-search" width="16" height="16" strokeWidth="1.55" />
    <input type="search" {...props} />
  </label>;
}

export function WorkRecordFilter({ icon, children, ...props }: ComponentProps<'select'> & { icon: IconName }) {
  return <label className={styles.recordFilter}>
    <Icon name={icon} width="14" height="14" strokeWidth="1.55" />
    <select {...props}>{children}</select>
    <Icon name="lucide-chevron-down" width="12" height="12" />
  </label>;
}

export function WorkRecordCreate({ label, field, create, initialGoal, goals = [], secondary, draftKey, verify }: {
  label: string; field: string;
  create: (name: string, id: string, goalId?: string) => Promise<void>;
  draftKey?: string; verify?: (creationId: string) => Promise<void>;
  initialGoal?: string; secondary?: boolean; goals?: { id: string; title: string }[];
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [savedDraft] = useState<{ name?: string; id?: string; unknown?: boolean }>(() => {
    try { return draftKey ? JSON.parse(sessionStorage.getItem(draftKey) || '{}') : {}; }
    catch { return {}; }
  });
  const creation = useRef(savedDraft.id || '');
  const titleId = useId();
  const [name, setName] = useState(savedDraft.name || '');
  const [unknown, setUnknown] = useState(Boolean(savedDraft.unknown));
  const [goalId, setGoalId] = useState(initialGoal || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saveDraft = (value: string, uncertain = unknown) => {
    if (!draftKey) return;
    try {
      if (value) sessionStorage.setItem(draftKey, JSON.stringify({ name: value, id: creation.current, unknown: uncertain }));
      else sessionStorage.removeItem(draftKey);
    } catch { /* Keep the draft in this dialog when storage is unavailable. */ }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true); setError('');
    creation.current ||= crypto.randomUUID();
    saveDraft(name, Boolean(verify));
    try {
      if (unknown && verify) await verify(creation.current);
      else await create(name.trim(), creation.current, goalId || undefined);
      dialog.current?.close();
      creation.current = ''; setName(''); setUnknown(false); saveDraft(''); setGoalId(initialGoal || '');
    } catch (error) {
      const { message, status } = error as { message: string; status?: number };
      const notFound = unknown && status === 404;
      const uncertain = Boolean(verify && !notFound && (!status || status >= 500 || [408, 409].includes(status)));
      setUnknown(uncertain);
      saveDraft(name, uncertain);
      setError(notFound ? '尚未找到原记录，可以重试同一次创建。' : uncertain ? '保存状态未确认，请先查证原记录。' : message);
    } finally { setBusy(false); }
  };
  return <>
    <button type="button" className={secondary ? styles.secondaryButton : styles.primaryButton} onClick={() => dialog.current?.showModal()}>{label}</button>
    <dialog ref={dialog} className={`${styles.itemDialog} ${styles.quickTaskDialog}`} aria-labelledby={titleId} onCancel={event => { if (busy) event.preventDefault(); }}>
      <form className={`dialog-form ${styles.itemEditor}`} onSubmit={event => void save(event)} onKeyDown={event => {
        if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
      }}>
        <header className="dialog-heading"><h2 id={titleId}>{label}</h2></header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>
          <label>{field}<input autoFocus required readOnly={busy || unknown} value={name} onChange={event => {
            setName(event.target.value); saveDraft(event.target.value);
          }} /></label>
          {initialGoal && <label>关联目标<select value={goalId} onChange={event => setGoalId(event.target.value)}>
            <option value="">无关联</option>{goals.map(goal => <option key={goal.id} value={goal.id}>{goal.title}</option>)}
          </select></label>}
          {error && <p role="alert" className={styles.itemError}>{error}</p>}
        </div>
        <footer className="dialog-footer"><div className={styles.itemActions}>
          <button type="button" disabled={busy} className={styles.secondaryButton} onClick={() => dialog.current?.close()}>取消</button>
          <button type="submit" disabled={busy || !name.trim()} className={styles.primaryButton}>{busy ? unknown ? '正在查证…' : '正在保存…' : unknown ? '查证原记录' : '创建'}</button>
        </div></footer>
      </form>
    </dialog>
  </>;
}

export function WorkRecordField({ label, value, type = 'text', save, trigger }: {
  label: string; value?: string; type?: 'text' | 'area' | 'date'; save: (next: string, expected: string | null) => Promise<unknown>;
  trigger?: ReactNode;
}) {
  const [draft, setDraft] = useState<{ value: string; original: string | null }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editorTrigger = useRef<HTMLButtonElement>(null);
  const closeEditor = () => {
    setDraft(undefined);
    setError('');
    requestAnimationFrame(() => editorTrigger.current?.focus({ preventScroll: true }));
  };
  if (!draft) return <button ref={editorTrigger} type="button" className={styles.factLink} onClick={() => {
    setDraft({ value: value || '', original: value ?? null });
  }} aria-label={'编辑' + label} title={trigger ? label : undefined}>
    {trigger ?? (value || '添加' + label)}
  </button>;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError('');
    try { await save(draft.value, draft.original); closeEditor(); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  const change = (value: string) => setDraft({ ...draft, value });
  return <form className={styles.taskTextEdit} onSubmit={event => void submit(event)}
    onKeyDown={event => {
      if (event.key === 'Escape' && !busy && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        closeEditor();
      }
      if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault();
    }}>
    {type === 'area' ? <textarea autoFocus aria-label={label} rows={3} value={draft.value} onChange={event => change(event.target.value)} />
      : <input autoFocus aria-label={label} type={type} value={draft.value} onChange={event => change(event.target.value)} />}
    <div className={styles.propertyActions}>
      <button disabled={busy} type="button" onClick={closeEditor}>取消</button>
      <button disabled={busy} type="submit">保存</button>
    </div>
    {error && <p role="alert" className={styles.itemError}>{error} 当前值 {value || '未设置'} <button type="button"
      onClick={() => { setDraft({ ...draft, original: value ?? null }); setError(''); }}>使用当前版本重试</button></p>}
  </form>;
}

export function WorkRecordOwner({ value, save, compact = false }: {
  value?: WorkResponsibility; compact?: boolean; save: (next: WorkResponsibility | null) => Promise<unknown>;
}) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <div className={styles.taskProperty}>
    {!compact && <span>负责人</span>}
    <button type="button" popoverTarget={id} title={compact ? '负责人' : undefined} aria-label={'项目或目标负责人 · ' + workPropertyText('assignee', value)}>
      {compact && value && <Icon name="lucide-user-round" width="14" height="14" strokeWidth="1.55" />}
      {compact && !value ? '设置负责人' : workPropertyText('assignee', value)}
    </button>
    <div id={id} ref={popover} className={styles.taskPropertyPopover} role="dialog" aria-label="项目或目标负责人" popover="auto" onKeyDown={workPickerKeys}
      onToggle={event => { setOpen(event.newState === 'open'); setError(''); }}>
      {open && <fieldset disabled={busy}><AssigneeChoices value={value} choose={value => {
        setBusy(true); setError('');
        void save(value ?? null).then(() => popover.current?.hidePopover()).catch(error => setError(error.message)).finally(() => setBusy(false));
      }} /></fieldset>}
      {error && <p className={styles.itemError} role="alert">{error}</p>}
    </div>
  </div>;
}

export function WorkCollaborationButton({ onClick, label = '和 Being 一起规划' }: { onClick: () => void; label?: string }) {
  return <button type="button" className={styles.collaborationButton} title={label} aria-label={label} onClick={onClick}>
    <Icon name="lucide-message-circle" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" /><span>{label}</span>
  </button>;
}

export function WorkCreationReceipt({ title, label, open, dismiss }: {
  title: string; label: string; open: () => void; dismiss: () => void;
}) {
  const closeRef = useRef(dismiss);
  closeRef.current = dismiss;
  useEffect(() => {
    const timer = window.setTimeout(() => closeRef.current(), 14000);
    return () => window.clearTimeout(timer);
  }, [title]);
  return <div className={styles.planReceipt} role="status">
    <span title={title}>已创建「{title}」</span>
    <button type="button" onClick={() => { open(); dismiss(); }}>{label}</button>
    <IconButton label="关闭创建提示" onClick={dismiss}><Icon name="chat-close" width="14" height="14" /></IconButton>
  </div>;
}
