import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { workEditableFields, workLifecycle, workLifecycles, workPriorities, type WorkAssignee, type WorkEditableField, type WorkItem, type WorkNumericField } from '../../../shared/work';
import type { WorkModel } from '../models/work';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { localTaskDates } from '../models/work-task-view';
import { readWorkContacts } from './work-status-share';
import styles from './work.module.scss';

type PropertyValue = Exclude<WorkItem[WorkEditableField], undefined> | null;
type WorkPropertyProps = { work: WorkModel; item: WorkItem; field: WorkEditableField };
export type QuickProperty = 'assignee' | 'priority' | 'planDate' | 'dueDate' | 'labels';

export function workPickerKeys(event: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp'].includes(event.key) || event.nativeEvent.isComposing ||
      (event.target instanceof HTMLInputElement && event.target.type !== 'search' && event.target.type !== 'checkbox' && !event.target.hasAttribute('data-picker-search'))) return;
  const options = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
    'button:enabled, input[type="checkbox"]:enabled',
  )).filter(control => control.getClientRects().length);
  if (!options.length) return;
  const index = options.indexOf(document.activeElement as HTMLElement);
  const next = event.key === 'ArrowDown' ? (index + 1) % options.length : index < 1 ? options.length - 1 : index - 1;
  event.preventDefault();
  options[next].focus();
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
        : field === 'description' && item.description ? <>
          <ChatMessageMarkdown content={item.description} onPlace={onPlace} className={styles.taskBrief} />
          <button type="button" onClick={edit}>编辑说明</button>
        </> : <button type="button" onClick={edit}>{field === 'description' ? '添加说明' : item.acceptanceCriteria?.length ? '编辑完成条件' : '添加完成条件'}</button>}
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

export function AssigneeChoices({ choose }: { choose: (value: WorkItem['assignee'] | null) => void }) {
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<WorkAssignee[]>([]);
  const [status, setStatus] = useState('正在读取联系人…');
  useEffect(() => {
    const controller = new AbortController();
    void readWorkContacts(controller.signal).then(entries => { setOptions(entries); setStatus(''); })
      .catch(() => { if (!controller.signal.aborted) setStatus('联系人暂时不可用'); });
    return () => controller.abort();
  }, []);
  return <>
    <input data-picker-search autoFocus aria-label="搜索负责人" placeholder="搜索联系人" value={query} onChange={event => setQuery(event.target.value)} />
    <button type="button" onClick={() => choose(null)}>未指定</button>
    <button type="button" onClick={() => choose({ role: 'self' })}>本人</button>
    <button type="button" onClick={() => choose({ role: 'being' })}>Being</button>
    {options.filter(option => [option.display, option.townId].some(value => value?.toLowerCase().includes(query.trim().toLowerCase())))
      .map(option => <button type="button" key={option.townId} onClick={() => choose(option)}>{option.display || option.townId}</button>)}
    {status && <p role="status">{status}</p>}
  </>;
}

export function WorkTaskProperty({ work, item, field, compact }: WorkPropertyProps & { field: QuickProperty; compact?: boolean }) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [labelError, setLabelError] = useState('');
  const [labelBusy, setLabelBusy] = useState(false);
  const label = workEditableFields[field];
  const draft = work.taskProperty(item, field);
  const value = draft ? draft.value : item[field];
  const ids = item.labelIds || [];
  const labels = work.snapshot?.taskSettings?.labels || [];
  const matchingLabels = labels.filter(row => (!row.archived || ids.includes(row.id)) && row.name.toLowerCase().includes(name.trim().toLowerCase()));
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
    work.editTaskProperty(item, field, next);
    void work.saveTaskProperty(item, field).then(saved => { if (saved && popover.current?.matches(':popover-open')) popover.current.hidePopover(); });
  };
  return <div className={styles.taskProperty}>
    {!compact && <span>{label}</span>}
    <button type="button" title={label} aria-label={label + ' · ' + workPropertyText(field, item[field])} popoverTarget={id}>
      {compact && (field === 'planDate' || field === 'dueDate') && item[field] && <small>{label}</small>}
      {workPropertyText(field, item[field])}
    </button>
    <div ref={popover} id={id} role="dialog" aria-label={label} popover="auto" className={styles.taskPropertyPopover} onKeyDown={workPickerKeys}
      onToggle={event => setOpen(event.newState === 'open')}>
      {open && <>
        <fieldset disabled={draft?.busy || draft?.conflict}>
          {field === 'assignee' ? <AssigneeChoices choose={next => choose(next ?? null)} />
            : field === 'priority' ? Object.entries(workPriorities).map(([priority, text]) =>
              <button key={priority} type="button" aria-pressed={value === priority} onClick={() => choose(priority)}>{text}</button>)
              : field === 'labels' ? <>
                <input data-picker-search autoFocus aria-label="搜索标签" placeholder="搜索或新建标签" maxLength={40} value={name} onChange={event => setName(event.target.value)} />
                {matchingLabels.map(label => <label key={label.id}>
                  <input type="checkbox" checked={ids.includes(label.id)} disabled={labelBusy} onChange={event => void saveLabels(
                    event.target.checked ? [...ids, label.id] : ids.filter(id => id !== label.id),
                  )} /> {label.name}{label.archived ? '（已归档）' : ''}
                </label>)}
                {name.trim() && !labels.some(row => row.name.toLowerCase() === name.trim().toLowerCase()) &&
                  <button type="button" disabled={labelBusy} onClick={() => void saveLabels(ids, name)}>新建「{name.trim()}」</button>}
                {name.trim() && !matchingLabels.length && labels.some(label => label.archived && label.name.toLowerCase() === name.trim().toLowerCase()) &&
                  <p>该名称已归档，可在 Plan 设置恢复。</p>}
                {!!ids.length && <button type="button" disabled={labelBusy} onClick={() => void saveLabels([])}>清除标签</button>}
                {labelError && <p role="alert">{labelError}</p>}
              </>
                : <>
                  <input type="date" aria-label={label} value={String(value || '')} onChange={event => choose(event.target.value)} />
                  <div className={styles.dateShortcuts}>
                    <button type="button" onClick={() => choose(localTaskDates().today)}>今天</button>
                    <button type="button" onClick={() => choose(localTaskDates().tomorrow)}>明天</button>
                    <button type="button" onClick={() => choose('')}>清除{label}</button>
                  </div>
                </>}
        </fieldset>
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

export function WorkTaskDeadline({ work, item }: { work: WorkModel; item: WorkItem }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const disclosure = useRef<HTMLDetailsElement>(null);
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
      if (disclosure.current) disclosure.current.open = false;
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return <details ref={disclosure} onToggle={event => {
    if (event.currentTarget.open) original.current = { dueDate: item.dueDate, dueTime: item.dueTime ?? null };
  }}>
    <summary>{item.dueTime ? `${item.dueTime.time} · ${item.dueTime.timeZone}` : '添加截止时刻'}</summary>
    <form onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      void save(String(values.get('time')), String(values.get('timeZone')));
    }}>
      <label>截止时刻<input type="time" name="time" required defaultValue={item.dueTime?.time} /></label>
      <label>截止时区<input name="timeZone" required defaultValue={item.dueTime?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone} /></label>
      <button type="submit" disabled={busy}>保存截止时刻</button>
      {item.dueTime && <button type="button" disabled={busy} onClick={() => void save('', '')}>仅保留截止日</button>}
      {error && <p role="alert">{error}</p>}
    </form>
  </details>;
}

export function WorkTaskState({ work, item, compact = false }: { work: WorkModel; item: WorkItem; compact?: boolean }) {
  const state = workLifecycle(item);
  const [completion, setCompletion] = useState<{ version: number; criteria: string[] }>();
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const apply = async (action: string, fields?: object) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await work.manageTask(item, action, fields); setCompletion(undefined); }
    catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return <div className={styles.taskStateControl}>
    {compact ? <button type="button" aria-label={state === 'open' ? '完成任务' : state === 'done' ? '重开任务' : '任务已取消'}
      title={workLifecycles[state]} disabled={state === 'cancelled' || busy}
      onClick={() => void apply(state === 'open' ? 'complete' : 'reopen')}>{state === 'done' ? '✓' : state === 'cancelled' ? '⊘' : '○'}</button>
      : <div className={styles.taskProperty}>
        <span>生命周期</span>
        <button type="button" popoverTarget={id} aria-label={'生命周期 · ' + workLifecycles[state]}>{workLifecycles[state]}</button>
        <div id={id} popover="auto" className={styles.taskPropertyPopover} role="dialog" aria-label="生命周期" onKeyDown={workPickerKeys}>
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

export function WorkTaskPhase({ work, item, compact }: { work: WorkModel; item: WorkItem; compact?: boolean }) {
  const id = useId();
  const popover = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const phases = work.snapshot?.taskSettings?.phases || [];
  const phase = phases.find(phase => phase.id === item.phaseId);
  const choose = async (phaseId: string) => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await work.manageTask(item, 'phase', { phaseId, expectedPhaseId: item.phaseId || '' });
      if (popover.current?.matches(':popover-open')) popover.current.hidePopover();
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return <div className={styles.taskProperty}>
    {!compact && <span>阶段</span>}
    <button type="button" popoverTarget={id} aria-label={'阶段 · ' + (phase?.name || '无阶段')}>
      {phase && <i className={styles.phaseDot} style={{ background: phase.color }} />}{phase?.name || '无阶段'}
    </button>
    <div ref={popover} id={id} popover="auto" className={styles.taskPropertyPopover} role="dialog" aria-label="工作阶段" onKeyDown={workPickerKeys}>
      <fieldset disabled={busy}>
        <button type="button" onClick={() => void choose('')}>无阶段</button>
        {phases.map(row => <button type="button" key={row.id} aria-pressed={item.phaseId === row.id} onClick={() => void choose(row.id)}>
          <i className={styles.phaseDot} style={{ background: row.color }} />{row.name}
        </button>)}
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </div>
  </div>;
}
