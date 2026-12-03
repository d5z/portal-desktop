import { thingsCopy } from '../../shared/lib/things-copy';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ToggleEvent } from 'react';
import { flushSync } from 'react-dom';
import { workEditableFields, workLifecycle, workPriorities, type WorkAssignee, type WorkEditableField, type WorkItem, type WorkNumericField } from '../../../shared/work';
import type { WorkModel } from '../models/work';
import { IconButton } from '../../shared/components/icon-button';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { Icon, type IconName } from '../../shared/icons/icon';

import type { PlaceTarget } from '../../shared/lib/navigation';
import { localTaskDates } from '../models/work-task-view';
import { readWorkContacts } from './work-status-share';
import { Calendar } from './plan-source/calendar';
import { SourceTaskTag } from './plan-source/exported-controls';
import arcMenu from './plan-source/dropdown-menu.module.scss';
import { clearMenuGlide, menuGlide } from '../../shared/components/react-bits/GlideSelectMotion';
import styles from './work.module.scss';

type PropertyValue = Exclude<WorkItem[WorkEditableField], undefined> | null;
type WorkPropertyProps = { work: WorkModel; item: WorkItem; field: WorkEditableField };
export type QuickProperty = 'assignee' | 'priority' | 'planDate' | 'dueDate' | 'labels';
const propertyIcons = {
  assignee: 'lucide-user-round',
  planDate: 'lucide-calendar-range',
  dueDate: 'lucide-calendar-clock',
  labels: 'lucide-tag',
} satisfies Record<Exclude<QuickProperty, 'priority'>, IconName>;
export const taskStateLabels = { open: '未完成', done: '已完成', cancelled: '已取消' } as const;
export const priorityIcons = {
  none: 'lucide-minus',
  low: 'work-priority-bars',
  medium: 'work-priority-bars',
  high: 'work-priority-bars',
  urgent: 'lucide-circle-alert',
} satisfies Record<WorkItem['priority'], IconName>;

export function workPickerKeys(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.nativeEvent.isComposing ||
      !(event.target instanceof Element) || event.target.closest('[popover]') !== event.currentTarget) return;
  if (event.key === 'Escape') {
    const picker = event.currentTarget;
    const trigger = document.querySelector<HTMLElement>(`[popovertarget="${CSS.escape(picker.id)}"]`);
    event.preventDefault();
    event.stopPropagation();
    picker.hidePopover();
    trigger?.focus({ preventScroll: true });
    return;
  }
  if (!['ArrowDown', 'ArrowUp'].includes(event.key) ||
      event.target.closest('[role="grid"], textarea, select, [contenteditable="true"]') ||
      (event.target instanceof HTMLInputElement && event.target.type !== 'search' && event.target.type !== 'checkbox' && !event.target.hasAttribute('data-picker-search'))) return;
  const options = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
    'button:enabled, input[type="checkbox"]:enabled, details > summary',
  )).filter(control => control.closest('[popover]') === event.currentTarget && control.getClientRects().length);
  if (!options.length) return;
  const index = options.indexOf(document.activeElement as HTMLElement);
  const next = event.key === 'ArrowDown' ? (index + 1) % options.length : index < 1 ? options.length - 1 : index - 1;
  event.preventDefault();
  options[next].focus();
}

export function focusWorkPicker(event: ToggleEvent<HTMLElement>) {
  const picker = event.currentTarget;
  const active = document.activeElement;
  if (event.target !== picker || event.newState !== 'open' || !active?.matches(':focus-visible') || picker.contains(active)) return;
  const controls = Array.from(picker.querySelectorAll<HTMLElement>('input:not([type="hidden"]):enabled, button:enabled, select:enabled, details > summary'))
    .filter(control => control.closest('[popover]') === picker && control.getClientRects().length);
  const initial = controls.find(control => control.matches('[data-picker-search], input[type="search"]'))
    ?? controls.find(control => control.matches('[aria-pressed="true"]')) ?? controls[0];
  initial?.focus({ preventScroll: true });
}

export function workCompactTaskDate(value: string) {
  return value.slice(0, 4) === String(new Date().getFullYear())
    ? `${Number(value.slice(5, 7))}月${Number(value.slice(8))}日` : value;
}

export function workPropertyText(field: WorkEditableField, value: WorkItem[WorkEditableField] | null) {
  if (field === 'priority') return workPriorities[value as keyof typeof workPriorities] || workPriorities.none;
  if (field === 'assignee') {
    const assignee = value as WorkItem['assignee'];
    return assignee ? 'role' in assignee ? assignee.role === 'self' ? '本人' : 'Being'
      : assignee.display || assignee.townId : '未指定';
  }
  if (Array.isArray(value)) return value.join(' · ') || '无';
  return String(value || (field === 'planDate' ? '未安排' : field === 'dueDate' ? '未设' : '无'));
}

function PropertySaveError({ work, item, field }: WorkPropertyProps) {
  const draft = work.taskProperty(item, field);
  if (!draft?.error) return null;
  return <div className={styles.propertyError}>
    <p role="alert">{draft.error}{draft.conflict && <> 当前值：{workPropertyText(field, item[field])}</>}</p>
    <button type="button" disabled={draft.busy} onClick={() => void work.saveTaskProperty(item, field, draft.conflict)}>
      {draft.conflict ? '确认覆盖当前值' : '重试'}
    </button>
  </div>;
}

export function WorkTaskTextEditor({ work, item, field, onPlace }: WorkPropertyProps & {
  field: 'title' | 'description' | 'acceptanceCriteria'; onPlace: (target: PlaceTarget) => void;
}) {
  const draft = work.taskProperty(item, field);
  const input = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const active = Boolean(draft);
  const label = workEditableFields[field];
  useEffect(() => { if (active) input.current?.focus({ preventScroll: true }); }, [active]);
  const value = field === 'acceptanceCriteria' ? (draft?.value as string[] | undefined)?.join('\n') || '' : String(draft?.value ?? '');
  if (!draft) {
    const edit = () => work.editTaskProperty(item, field);
    return <div className={styles.taskTextField}>
      {field === 'title' ? <h2 title={item.title}><button type="button" onClick={edit} aria-label={'编辑标题 · ' + item.title}>{item.title}</button></h2>
        : field === 'description' && item.description ? <div className={styles.taskDescriptionReading}>
          <ChatMessageMarkdown content={item.description} onPlace={onPlace} className={styles.taskBrief} />
          <IconButton label="编辑说明" onClick={edit}><Icon name="lucide-pencil" width="14" height="14" strokeWidth="1.6" /></IconButton>
        </div> : <button type="button" onClick={edit}>{field === 'description' ? '添加说明' : item.acceptanceCriteria?.length ? '编辑完成条件' : '添加完成条件'}</button>}
    </div>;
  }
  const submit = () => { if (!draft.conflict) void work.saveTaskProperty(item, field); };
  return <form className={styles.taskTextEdit} onSubmit={event => { event.preventDefault(); submit(); }} onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      if (event.key === 'Enter' && field === 'title') event.preventDefault();
      return;
    }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); work.cancelTaskProperty(item, field); }
  }}>
    {field === 'title' ? <input ref={element => { input.current = element; }} aria-label={label} required maxLength={200}
      value={value} readOnly={draft.busy} onChange={event => work.editTaskProperty(item, field, event.target.value)} />
      : <textarea ref={element => { input.current = element; }} aria-label={label} rows={4}
        placeholder={field === 'acceptanceCriteria' ? '每行一项' : undefined} value={value} readOnly={draft.busy}
        onChange={event => work.editTaskProperty(item, field, field === 'acceptanceCriteria' ? event.target.value.split('\n') : event.target.value)} />}
    <PropertySaveError work={work} item={item} field={field} />
    <div className={styles.propertyActions}>
      <button type="button" disabled={draft.busy} onClick={() => work.cancelTaskProperty(item, field)}>取消</button>
      <button type="submit" className={styles.primaryButton} disabled={draft.busy || draft.conflict || (field === 'title' && !value.trim())}>
        {draft.busy ? '保存中…' : '保存'}
      </button>
    </div>
  </form>;
}

export function AssigneeChoices({ value, choose }: { value?: WorkItem['assignee'] | null; choose: (value: WorkItem['assignee'] | null) => void }) {
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<WorkAssignee[]>([]);
  const [status, setStatus] = useState('正在读取联系人…');
  const search = query.trim().toLocaleLowerCase('zh-CN');
  useEffect(() => {
    const controller = new AbortController();
    void readWorkContacts(controller.signal).then(entries => { setOptions(entries); setStatus(''); })
      .catch(() => { if (!controller.signal.aborted) setStatus('联系人暂时不可用'); });
    return () => controller.abort();
  }, []);
  const contacts = options.filter(option => [option.display, option.townId].some(text => text?.toLocaleLowerCase('zh-CN').includes(search)));
  const role = value && 'role' in value ? value.role : undefined;
  return <>
    <input data-picker-search autoFocus aria-label="搜索负责人" placeholder="搜索联系人" value={query} onChange={event => setQuery(event.target.value)} />
    <button type="button" aria-pressed={!value} onClick={() => choose(null)}>未指定</button>
    <button type="button" aria-pressed={role === 'self'} onClick={() => choose({ role: 'self' })}>本人</button>
    <button type="button" aria-pressed={role === 'being'} onClick={() => choose({ role: 'being' })}>Being</button>
    {contacts
      .map(option => <button type="button" key={option.townId} aria-pressed={Boolean(value && 'townId' in value && value.townId === option.townId)} onClick={() => choose(option)}>{option.display || option.townId}</button>)}
    {status ? <p role="status">{status}</p> : search && !contacts.length && <p role="status">没有匹配的联系人</p>}
  </>;
}

export function TaskDateChoices({ label, value, choose }: { label: string; value: string; choose: (value: string) => void }) {
  const { today, tomorrow } = localTaskDates();
  return <>
    <input type="date" aria-label={label} value={value} onChange={event => choose(event.target.value)} />
    <div className={styles.sourceCalendar} role="group" aria-label={label + '日历'}>
      <Calendar locale="zh-CN" value={value ? new Date(value + 'T00:00:00') : undefined}
        onChange={date => choose(localTaskDates(date).today)} />
    </div>
    <div className={styles.dateShortcuts}>
      <button type="button" onClick={() => choose(today)}>今天</button>
      <button type="button" onClick={() => choose(tomorrow)}>明天</button>
      <button type="button" onClick={() => choose('')}>清除{label}</button>
    </div>
  </>;
}

export function TaskPriorityChoices({ value, choose }: { value: PropertyValue | undefined; choose: (priority: WorkItem['priority']) => void }) {
  return (Object.keys(workPriorities) as WorkItem['priority'][]).map(priority =>
    <button key={priority} type="button" className={styles.propertyChoice} aria-pressed={value === priority} onClick={() => choose(priority)}>
      <Icon data-priority-glyph={priority} name={priorityIcons[priority]} width="14" height="14" strokeWidth="1.6" />{workPriorities[priority]}
      {value === priority && <Icon name="chat-check" width="14" height="14" strokeWidth="1.7" />}
    </button>);
}

export function WorkTaskProperty({ work, item, field, compact, option, iconOnly, listTag, showDateLabel = true }: WorkPropertyProps & {
  field: QuickProperty;
  compact?: boolean;
  option?: boolean;
  iconOnly?: boolean;
  listTag?: boolean;
  showDateLabel?: boolean;
}) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [labelError, setLabelError] = useState('');
  const [labelBusy, setLabelBusy] = useState(false);
  const label = workEditableFields[field];
  const draft = work.taskProperty(item, field);
  const value = draft ? draft.value : item[field];
  const currentText = workPropertyText(field, item[field]);
  const propertyTitle = label + ' · ' + currentText + (field === 'dueDate' && item.dueTime ? ` · ${item.dueTime.time} ${item.dueTime.timeZone}` : '');
  const dateValue = field === 'planDate' || field === 'dueDate' ? item[field] : undefined;
  const rowDate = compact && dateValue ? workCompactTaskDate(dateValue) : currentText;
  const ids = item.labelIds || [];
  const labels = work.snapshot?.taskSettings?.labels || [];
  const labelSearch = name.trim().toLocaleLowerCase('zh-CN');
  const matchingLabels = labels.filter(row => (!row.archived || ids.includes(row.id)) && row.name.toLocaleLowerCase('zh-CN').includes(labelSearch));
  const existingLabel = labels.find(row => row.name.toLocaleLowerCase('zh-CN') === labelSearch);
  const saveLabels = async (labelIds: string[], newName?: string) => {
    if (labelBusy) return;
    setLabelBusy(true); setLabelError('');
    try {
      await work.manageTask(item, 'labels', { labelIds, expectedLabelIds: ids, name: newName });
      if (newName) setName('');
    } catch (error) { setLabelError((error as Error).message); }
    finally { setLabelBusy(false); }
  };
  const choose = (next: PropertyValue) => {
    const picker = popover.current;
    const menu = option ? picker?.parentElement?.closest<HTMLElement>('[popover]:popover-open') : null;
    work.editTaskProperty(item, field, next);
    void work.saveTaskProperty(item, field).then(saved => {
      if (!saved) return;
      if (picker?.matches(':popover-open')) picker.hidePopover();
      if (menu?.matches(':popover-open')) menu.hidePopover();
    });
  };
  const glyph = field === 'priority' ? priorityIcons[item.priority] : propertyIcons[field];
  return <div className={styles.taskProperty} data-property-option={option || undefined}>
    {!compact && !option && <span>{label}</span>}
    <button type="button" title={propertyTitle} aria-label={option ? label : label + ' · ' + currentText}
      className={option ? arcMenu.item : undefined} data-plan-tag-button={listTag || undefined} popoverTarget={id}>
      {listTag ? <SourceTaskTag leading={<Icon data-priority-glyph={field === 'priority' ? item.priority : undefined} name={glyph} width="12" height="12" strokeWidth="1.6" />}>
        {dateValue && showDateLabel && <><span>{label}</span>{' '}</>}{rowDate}
      </SourceTaskTag>
        : <>
          <span className={option ? arcMenu.icon : undefined} data-property-glyph>
            <Icon data-priority-glyph={field === 'priority' ? item.priority : undefined} name={glyph} width="14" height="14" strokeWidth="1.6" />
          </span>
          {option ? label : !iconOnly && <>{rowDate}
            {field === 'dueDate' && item.dueTime && ` · ${item.dueTime.time}`}
          </>}
          {option && <Icon name="lucide-chevron-right" width="14" height="14" strokeWidth="1.6" />}
        </>}
    </button>
    <div ref={popover} id={id} role="dialog" aria-label={label} popover="auto" className={styles.taskPropertyPopover}
      {...(field === 'priority' ? menuGlide : {})} data-plan-glide={field === 'priority' || undefined} data-priority-picker={field === 'priority' || undefined}
      data-date-picker={Boolean(field === 'planDate' || field === 'dueDate') || undefined} onKeyDown={workPickerKeys}
      onBeforeToggle={event => {
        if (event.target !== event.currentTarget) return;
        if (event.newState === 'open') {
          // Measure and paint the native popover with its contents already mounted.
          flushSync(() => setOpen(true));
        } else if (field === 'priority') clearMenuGlide(event.currentTarget);
      }}
      onToggle={event => {
        if (event.target !== event.currentTarget) return;
        if (event.newState === 'open') focusWorkPicker(event);
        else setOpen(false);
      }}>
      {field === 'priority' && <span className="glide-select__pill" aria-hidden="true" />}
      {open && <>
        <fieldset disabled={draft?.busy || draft?.conflict}>
          {field === 'assignee' ? <AssigneeChoices value={item.assignee} choose={next => choose(next ?? null)} />
            : field === 'priority' ? <TaskPriorityChoices value={value} choose={choose} />
              : field === 'labels' ? <>
                <input data-picker-search autoFocus aria-label="搜索标签" placeholder="搜索或新建标签" maxLength={40} value={name} onChange={event => setName(event.target.value)} />
                {matchingLabels.map(label => <label key={label.id}>
                  <input type="checkbox" checked={ids.includes(label.id)} disabled={labelBusy} onChange={event => void saveLabels(
                    event.target.checked ? [...ids, label.id] : ids.filter(id => id !== label.id),
                  )} /> {label.name}{label.archived ? '（已归档）' : ''}
                </label>)}
                {labelSearch && !existingLabel &&
                  <button type="button" disabled={labelBusy} onClick={() => void saveLabels(ids, name)}>新建「{name.trim()}」</button>}
                {labelSearch && !matchingLabels.length && existingLabel?.archived &&
                  <p>{thingsCopy.archivedLabel}</p>}
                {!!ids.length && <button type="button" disabled={labelBusy} onClick={() => void saveLabels([])}>清除标签</button>}
                {labelError && <p role="alert">{labelError}</p>}
              </>
                : <TaskDateChoices label={label} value={String(value || '')} choose={choose} />}
        </fieldset>
        {field === 'dueDate' && item.dueDate && <WorkTaskDeadline work={work} item={item} />}
        <PropertySaveError work={work} item={item} field={field} />
      </>}
    </div>
  </div>;
}

export function WorkTaskNumber({ work, item, field }: { work: WorkModel; item: WorkItem; field: WorkNumericField }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const value = item.numericValues?.[field.id];
  return <details>
    <summary>{field.name} · {value === undefined ? '未设置' : `${value} ${field.unit}`}</summary>
    {field.writable && <form onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      const input = new FormData(event.currentTarget).get('value');
      setBusy(true); setError('');
      try {
        await work.workRequest(`items/${item.id}/field-values`, 'PATCH', {
          fieldId: field.id, value: input === '' ? null : Number(input), expected: value ?? null,
        });
        await work.refresh();
      } catch (error) { setError((error as Error).message); }
      finally { setBusy(false); }
    }}>
      <label>{field.name}（{field.unit}）<input type="number" step="any" name="value" defaultValue={value} /></label>
      <button type="submit" disabled={busy}>保存数值</button>
      {error && <p role="alert">{error}</p>}
    </form>}
  </details>;
}

function WorkTaskDeadline({ work, item }: { work: WorkModel; item: WorkItem }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const original = useRef({ dueDate: item.dueDate, dueTime: item.dueTime ?? null });
  const save = async (time: string, timeZone: string) => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await work.workRequest(`items/${item.id}`, 'PATCH', {
        dueDate: original.current.dueDate, dueTime: time ? { time, timeZone } : null,
        expectedFields: original.current,
      });
      await work.refresh();
      setExpanded(false);
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return <div className={styles.deadlineDisclosure}>
    <button type="button" className={arcMenu.item} aria-expanded={expanded} disabled={busy} onClick={() => {
      if (!expanded) original.current = { dueDate: item.dueDate, dueTime: item.dueTime ?? null };
      setExpanded(!expanded);
    }}>
      <span className={arcMenu.icon}><Icon name="lucide-calendar-clock" width="14" height="14" /></span>
      {item.dueTime ? `${item.dueTime.time} · ${item.dueTime.timeZone}` : '添加截止时刻'}
      <Icon name="lucide-chevron-right" width="14" height="14" />
    </button>
    {expanded && <form onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      void save(String(values.get('time')), String(values.get('timeZone')));
    }}>
      <label>截止时刻<input type="time" name="time" required defaultValue={item.dueTime?.time} /></label>
      <label>截止时区<input name="timeZone" required defaultValue={item.dueTime?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone} /></label>
      <button type="submit" disabled={busy}>保存截止时刻</button>
      {item.dueTime && <button type="button" disabled={busy} onClick={() => void save('', '')}>仅保留截止日</button>}
      {error && <p role="alert">{error}</p>}
    </form>}
  </div>;
}

export function WorkTaskState({ work, item, compact = false }: { work: WorkModel; item: WorkItem; compact?: boolean }) {
  const state = workLifecycle(item);
  const completionAction = state === 'open' ? '完成任务' : state === 'done' ? '重开任务' : '任务已取消';
  const [completion, setCompletion] = useState<{ version: number; criteria: string[] }>();
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const apply = async (action: string, fields?: object) => {
    if (busy) return;
    const endpoint = work.endpoint;
    setBusy(true); setError('');
    try {
      const saved = await work.manageTask(item, action, fields);
      setCompletion(undefined);
      if (endpoint === work.endpoint && workLifecycle(saved) !== state) {
        if (action === 'complete') work.notify?.(`已标记完成 · ${saved.title}`);
        if (action === 'reopen') work.notify?.(`已重开任务 · ${saved.title}`);
      }
    }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return <div className={styles.taskStateControl}>
    {compact ? <button type="button" className={styles.taskCompletion} data-state={state}
      aria-label={completionAction}
      title={completionAction} disabled={state === 'cancelled' || busy}
      onClick={() => void apply(state === 'open' ? 'complete' : 'reopen')}>
      <Icon name={state === 'open' ? 'lucide-circle' : state === 'done' ? 'lucide-circle-check' : 'lucide-circle-minus'}
        width="17" height="17" strokeWidth="1.6" />
    </button>
      : <div className={styles.taskProperty}>
        <span>任务状态</span>
        <button type="button" popoverTarget={id} aria-label={'任务状态 · ' + taskStateLabels[state]}>{taskStateLabels[state]}</button>
        <div id={id} popover="auto" className={styles.taskPropertyPopover} role="dialog" aria-label="任务状态" onKeyDown={workPickerKeys} onToggle={focusWorkPicker}>
          <fieldset disabled={busy}>
            {state === 'open' ? <>
              <button type="button" onClick={() => void apply('complete')}>完成任务</button>
              {!item.selfStartedAt && !item.archived && <button type="button" onClick={() => void apply('start-self')}>标记本人开工</button>}
              {!!item.acceptanceCriteria?.length && !completion && <button type="button" onClick={() =>
                setCompletion({ version: item.planHistory?.at(-1)?.version || 1, criteria: item.acceptanceCriteria! })}>按条件确认完成</button>}
              {completion && <form onSubmit={event => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  void apply('complete', { judgement: {
                    version: completion.version,
                    basis: data.get('basis'), exception: data.get('exception') || undefined,
                  } });
                }}>
                  <ol>{completion.criteria.map((criterion, index) => <li key={index}>{criterion}</li>)}</ol>
                  <label>完成依据<textarea name="basis" required /></label>
                  <label>明确同意的例外<textarea name="exception" /></label>
                  <button type="button" onClick={() => setCompletion(undefined)}>返回任务操作</button>
                  <button type="submit">确认完成</button>
                </form>}
              <button type="button" onClick={() => void apply('cancel')}>取消任务（保留已有运行）</button>
            </> : <button type="button" onClick={() => void apply('reopen')}>重开任务</button>}
            <button type="button" onClick={() => void apply(item.archived ? 'restore' : 'archive')}>{item.archived ? '恢复归档' : '归档任务'}</button>
          </fieldset>
        </div>
      </div>}
    {error && <p className={styles.itemError} role="alert">{error}</p>}
  </div>;
}

export function WorkTaskPhase({ work, item, compact, option }: { work: WorkModel; item: WorkItem; compact?: boolean; option?: boolean }) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const phases = work.snapshot?.taskSettings?.phases || [];
  const phase = phases.find(phase => phase.id === item.phaseId);
  const choose = async (phaseId: string) => {
    if (busy) return;
    const menu = option ? popover.current?.parentElement?.closest<HTMLElement>('[popover]:popover-open') : null;
    setBusy(true); setError('');
    try {
      if (phaseId !== (item.phaseId || '')) await work.manageTask(item, 'phase', { phaseId, expectedPhaseId: item.phaseId || '' });
      if (popover.current?.matches(':popover-open')) popover.current.hidePopover();
      if (menu?.matches(':popover-open')) menu.hidePopover();
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return <div className={styles.taskProperty} data-property-option={option || undefined}>
    {!compact && !option && <span>阶段</span>}
    <button type="button" popoverTarget={id} className={option ? arcMenu.item : undefined} aria-label={option ? '阶段' : '阶段 · ' + (phase?.name || '无阶段')}>
      {option ? <><span className={arcMenu.icon}><Icon name="lucide-circle" width="14" height="14" /></span>阶段<Icon name="lucide-chevron-right" width="14" height="14" /></>
        : <>{phase && <i className={styles.phaseDot} style={{ background: phase.color }} />}{phase?.name || '无阶段'}</>}
    </button>
    <div ref={popover} id={id} popover="auto" className={styles.taskPropertyPopover} role="dialog" aria-label="工作阶段" onKeyDown={workPickerKeys} onToggle={focusWorkPicker}>
      <fieldset disabled={busy}>
        <button type="button" aria-pressed={!phase} onClick={() => void choose('')}>无阶段</button>
        {phases.map(row => <button type="button" key={row.id} aria-pressed={item.phaseId === row.id} onClick={() => void choose(row.id)}>
          <i className={styles.phaseDot} style={{ background: row.color }} />{row.name}
        </button>)}
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </div>
  </div>;
}
