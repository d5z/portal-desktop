import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { workPriorities, type WorkItem } from '../../../shared/work';
import { Dialog } from '../../shared/components/dialog';
import { IconButton } from '../../shared/components/icon-button';
import { Icon, type IconName } from '../../shared/icons/icon';
import type { AppModel } from '../models/app';
import { SplitChatToggle } from './navigation';
import {
  AssigneeChoices, focusWorkPicker, priorityIcons, TaskDateChoices, TaskPriorityChoices, workCompactTaskDate, workPickerKeys, workPropertyText,
} from './work-task-properties';
import { workPhaseIcon } from './work-stage-mark';
import { clearMenuGlide, menuGlide } from '../../shared/components/react-bits/GlideSelectMotion';
import styles from './work.module.scss';

function DraftProperty({ label, value, icon, disabled, children, priority, date, color }: {
  label: string; value?: string; icon: IconName; disabled: boolean; children: (close: () => void) => ReactNode;
  priority?: WorkItem['priority']; date?: boolean; color?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const close = () => {
    popup.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  };
  return <div className={styles.newTaskProperty}>
    <button ref={trigger} type="button" className={styles.newTaskChip} disabled={disabled} popoverTarget={id}
      aria-haspopup="dialog" aria-expanded={open} aria-label={value ? label + ' · ' + value : label} title={label}>
      <Icon name={icon} width="14" height="14" strokeWidth="1.6" data-priority-glyph={priority} style={color ? { color } : undefined} />
      <span>{value || label}</span>
    </button>
    <div ref={popup} id={id} role="dialog" aria-label={label} popover="auto"
      className={`${styles.taskPropertyPopover} ${styles.newTaskPicker}`}
      {...(priority ? menuGlide : {})} data-priority-picker={Boolean(priority) || undefined} data-plan-glide={Boolean(priority) || undefined}
      data-date-picker={date || undefined}
      onBeforeToggle={event => {
        if (event.target !== event.currentTarget) return;
        if (event.newState === 'open') flushSync(() => setOpen(true));
        else if (priority) clearMenuGlide(event.currentTarget);
      }}
      onToggle={event => {
        if (event.target !== event.currentTarget) return;
        if (event.newState === 'open') focusWorkPicker(event);
        else setOpen(false);
      }} onKeyDown={event => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.type === 'search') event.preventDefault();
        workPickerKeys(event);
      }}>
      {priority && <span className="glide-select__pill" aria-hidden="true" />}
      {open && <fieldset disabled={disabled}>{children(close)}</fieldset>}
    </div>
  </div>;
}

function DraftChoices({ label, options, picked, single, clear, choose }: {
  label: string; options: { id: string; name: string }[]; picked: readonly string[];
  single?: boolean; clear?: string; choose: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const matches = options.filter(row => row.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <>
    <input type="search" data-picker-search aria-label={'搜索' + label} placeholder={'搜索' + label} value={query} onChange={event => setQuery(event.target.value)} />
    {clear && <button type="button" aria-pressed={!picked.length} onClick={() => choose('')}>{clear}</button>}
    {matches.map(row => single
      ? <button type="button" key={row.id} aria-pressed={picked.includes(row.id)} onClick={() => choose(row.id)}>
        {row.name}{options.some(other => other.id !== row.id && other.name === row.name) && ` · ${row.id.slice(-6)}`}
      </button>
      : <label key={row.id}><input type="checkbox" checked={picked.includes(row.id)} onChange={() => choose(row.id)} />{row.name}</label>)}
    {!matches.length && <p role="status">{query.trim() ? '没有匹配项' : '暂无' + label}</p>}
  </>;
}

export function WorkNewTask({ app }: { app: AppModel }) {
  const work = app.work;
  const draft = work.quickTask;
  const title = useRef<HTMLInputElement>(null);
  const description = useRef<HTMLTextAreaElement>(null);
  const firstTaskPanel = useRef<Element | null>(null);
  const [showMore, setShowMore] = useState(false);
  const extraId = useId();
  useLayoutEffect(() => {
    if (draft?.open) {
      const panel = title.current?.closest(`.${styles.work}`);
      firstTaskPanel.current = panel?.querySelector(`.${styles.firstTaskEmpty}`) ? panel : null;
      title.current?.focus();
      return;
    }
    setShowMore(false);
    const panel = firstTaskPanel.current;
    firstTaskPanel.current = null;
    // Saving the first task removes the dialog's original opener with the empty state.
    if (panel && document.activeElement === document.body) {
      panel.querySelector<HTMLButtonElement>(`.${styles.headerActions} > [data-plan-source="new-task"]`)?.focus({ preventScroll: true });
    }
  }, [draft?.open]);
  if (!draft?.open) return null;
  const locked = Boolean(draft.busy || draft.creationId);
  const scope = draft.scope;
  const context = scope?.kind || 'projectId';
  const relation = context === 'parentId' ? '上级任务' : context === 'goalId' ? '关联目标' : '归属项目';
  const choices = context === 'projectId' ? work.projects.map(row => ({ id: row.id, name: row.name, archived: row.archived }))
    : context === 'goalId' ? work.goals.map(row => ({ id: row.id, name: row.title, archived: row.archived }))
      : work.snapshot?.items?.map(row => ({ id: row.id, name: row.title, archived: row.archived })) || [];
  const sourceName = choices.find(row => row.id === scope?.id)?.name;
  const settings = work.snapshot?.taskSettings;
  const phases = settings?.phases || [];
  const phase = phases.find(row => row.id === (draft.phaseId ?? settings?.defaultPhaseId));
  const properties = draft.properties || {};
  const priority = properties.priority || 'none';
  const selectedLabels = properties.labels || [];
  const updateProperties = (changes: typeof properties) => work.updateQuickTask({ properties: { ...properties, ...changes } });
  const dateChip = (field: 'planDate' | 'dueDate', label: string, icon: IconName) =>
    <DraftProperty label={label} value={properties[field] ? workCompactTaskDate(properties[field]) : undefined}
      icon={icon} disabled={locked} date>
      {close => <TaskDateChoices label={label} value={properties[field] || ''} choose={value => { updateProperties({ [field]: value }); close(); }} />}
    </DraftProperty>;
  return <Dialog open onClose={() => work.closeQuickTask()} busy={Boolean(draft.busy)} className={styles.newTaskDialog}
    aria-labelledby="work-new-task-title">
    <form className={`dialog-form ${styles.newTaskForm}`} onSubmit={event => {
      event.preventDefault();
      void work.submitQuickTask();
    }}>
      <header className="dialog-heading">
        <h2 id="work-new-task-title">新建任务</h2>
        <IconButton label="取消" onClick={() => work.closeQuickTask()} disabled={Boolean(draft.busy)}>
          <Icon name="lucide-x" width="16" height="16" />
        </IconButton>
      </header>
      <div className={`dialog-body ${styles.newTaskBody}`}>
        <input ref={title} required maxLength={200} aria-label="任务标题" placeholder="任务标题" autoFocus
          readOnly={locked} value={draft.title}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
          }}
          onChange={event => work.updateQuickTask({ title: event.target.value })} />
        {draft.showDescription ? <textarea ref={description} rows={3} aria-label="说明（可选）" placeholder="说明（可选）"
          readOnly={locked} value={draft.description}
          onChange={event => work.updateQuickTask({ description: event.target.value })} />
          : <button type="button" className={styles.quickDescription} aria-label="添加说明" disabled={locked}
            onClick={() => {
              work.updateQuickTask({ showDescription: true });
              requestAnimationFrame(() => description.current?.focus());
            }}>
            添加说明…
          </button>}
      </div>
      <div className={styles.newTaskProperties}>
        <div className={styles.newTaskChips} role="group" aria-label="任务属性">
          <DraftProperty label="阶段" value={phase?.name || (draft.phaseId === '' ? '无阶段' : undefined)}
            icon={workPhaseIcon(phase?.id || '')} disabled={locked} color={phase?.color}>
            {close => <>
              <button type="button" aria-pressed={draft.phaseId === undefined} onClick={() => {
                work.updateQuickTask({ phaseId: undefined }); close();
              }}>使用默认阶段</button>
              <button type="button" aria-pressed={draft.phaseId === ''} onClick={() => {
                work.updateQuickTask({ phaseId: '' }); close();
              }}>无阶段</button>
              {phases.map(row => <button type="button" className={styles.propertyChoice} key={row.id}
                aria-pressed={draft.phaseId === row.id} onClick={() => { work.updateQuickTask({ phaseId: row.id }); close(); }}>
                <Icon name={workPhaseIcon(row.id)} width="14" height="14" strokeWidth="1.6" style={{ color: row.color }} />{row.name}
              </button>)}
            </>}
          </DraftProperty>
          <DraftProperty label="优先级" icon={priorityIcons[priority]} priority={priority} disabled={locked}
            value={priority !== 'none' ? workPriorities[priority] : undefined}>
            {close => <TaskPriorityChoices value={priority} choose={value => { updateProperties({ priority: value }); close(); }} />}
          </DraftProperty>
          <DraftProperty label="负责人" icon="lucide-user-round" disabled={locked}
            value={draft.assignee ? workPropertyText('assignee', draft.assignee) : undefined}>
            {close => <AssigneeChoices value={draft.assignee} choose={assignee => { work.updateQuickTask({ assignee: assignee || undefined }); close(); }} />}
          </DraftProperty>
          <DraftProperty label={relation} value={sourceName} icon={context === 'projectId' ? 'lucide-folder' : context === 'goalId' ? 'lucide-target' : 'lucide-list-todo'}
            disabled={locked}>
            {close => <DraftChoices label={context === 'projectId' ? '项目' : context === 'goalId' ? '目标' : '上级任务'} options={choices.filter(row => !row.archived)}
              picked={scope?.id ? [scope.id] : []} single clear={context === 'projectId' ? '未分配项目' : '清除关联'} choose={id => {
                work.updateQuickTask({ scope: { kind: context, id } }); close();
              }} />}
          </DraftProperty>
          <DraftProperty label="标签" icon="lucide-tag" disabled={locked}
            value={selectedLabels.length ? selectedLabels.length === 1 ? selectedLabels[0] : `${selectedLabels.length} 个标签` : undefined}>
            {() => <DraftChoices label="标签" options={(settings?.labels || []).filter(row => !row.archived).map(row => ({ id: row.name, name: row.name }))}
              picked={selectedLabels} choose={name => updateProperties({ labels: selectedLabels.includes(name) ? selectedLabels.filter(row => row !== name) : [...selectedLabels, name] })} />}
          </DraftProperty>
          <IconButton className={styles.newTaskChip} label="更多属性" aria-expanded={showMore} aria-controls={extraId}
            disabled={locked} onClick={() => setShowMore(!showMore)}><Icon name="lucide-ellipsis" width="15" height="15" /></IconButton>
        </div>
        <div id={extraId} className={styles.newTaskChips} hidden={!showMore && !properties.planDate && !properties.dueDate}
          role="group" aria-label="日期属性">
          {(showMore || properties.planDate) && dateChip('planDate', '计划日', 'lucide-calendar-range')}
          {(showMore || properties.dueDate) && dateChip('dueDate', '截止日', 'lucide-calendar-clock')}
        </div>
      </div>
      <footer className="dialog-footer">
        {draft.error && <p role="alert" className={styles.itemError}>{draft.error}</p>}
        <div className={styles.newTaskActions}>
          <SplitChatToggle id="work-create-toggle-being" subject="Being" icon="lucide-message-circle" showLabel
            expanded={app.chatSplitOpen} onToggle={app.toggleChatSplit} />
          <button type="submit" className={styles.primaryButton} disabled={Boolean(draft.busy) || !draft.title.trim()}>
            {draft.busy === 'saving' ? '正在保存…' : draft.busy === 'checking' ? '正在查证…' : draft.retryConfirmed ? '重试原提交' : draft.creationId ? '查证原任务' : '创建任务'}
            {!locked && <kbd aria-hidden="true">↵</kbd>}
          </button>
        </div>
      </footer>
    </form>
  </Dialog>;
}
