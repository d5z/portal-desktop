import { createPortal } from 'react-dom';
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { IconButton } from '../../shared/components/icon-button';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import {
  changeTaskFilter, sameTaskView, showTaskField, taskDisplayLabels, taskFilterLabels, taskGroupLabels, taskSortLabels, taskViewPresentation,
  type TaskDisplay, type TaskDisplayField, type TaskFilterField, type TaskFilterOptions,
} from '../models/work-task-view';
import { WorkChoiceList, WorkFieldPicker, WorkPopover } from './work-picker';
import { WorkViewSwitch } from './work-view-switch';
import styles from './work-task-toolbar.module.scss';
import { WorkButton, WorkIconButton } from './work-button';
import { WorkSearchField } from './work-search-field';
import workStyles from './work.module.scss';

const filterFields = Object.keys(taskFilterLabels) as TaskFilterField[];
const filterIcons: Record<TaskFilterField, WorkIconName> = {
  projectId: 'project', goal: 'goal', stage: 'task', lifecycle: 'time', priority: 'priority', labels: 'tag', assignee: 'person', dueDate: 'deadline',
};
const displayFields = Object.keys(taskDisplayLabels) as TaskDisplayField[];
const displayOptions = {
  showDone: '已完成任务',
  showCancelled: '已取消任务',
  showEmptyGroups: '空分组',
} as const;
const groupChoices = Object.entries(taskGroupLabels).map(([value, label]) => ({ value, label }));
const orderChoices = Object.entries(taskSortLabels).map(([value, label]) => value === 'manual'
  ? { value, label: '请选择字段', disabled: true }
  : { value, label });
const orderDirections = [{ value: 'asc', label: '升序' }, { value: 'desc', label: '降序' }] as const;
type DisplaySetting = 'group' | 'sort' | 'direction';
const displayChoiceWidth = 180;

export function WorkTaskToolbar({ work, options, taskCount, sessionCount, shownTasks, shownSessions, scopeName, host, inspector, selection }: {
  work: WorkModel; options: TaskFilterOptions; taskCount: number; sessionCount: number; shownTasks: number; shownSessions: number; scopeName: string;
  selection?: { active: boolean; toggle: () => void };
  host?: HTMLDivElement | null; inspector?: { open: boolean; toggle: () => void };
}) {
  const { search, filters } = work.taskView;
  const id = useId();
  const filterId = id + '-filter';
  const displayId = id + '-display';
  const searchInput = useRef<HTMLInputElement>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const [searchOpen, setSearchOpen] = useState<boolean>();
  const searchExpanded = searchOpen ?? !!search;
  const [filterOpen, setFilterOpen] = useState(false);
  const [displayOpen, setDisplayOpen] = useState(false);
  const [displaySetting, setDisplaySetting] = useState<DisplaySetting>();
  const [field, setField] = useState<TaskFilterField>();
  const fields = filterFields.filter(key => options[key].length || filters[key]?.length);
  const conditions = fields.flatMap(key => (filters[key] || []).map(value => {
    const option = options[key].find(row => row.value === value);
    return { key, value, label: option?.label ?? (value || '未设置'), detail: option?.detail };
  }));
  const count = [`${taskCount} 项任务`, sessionCount > 0 && `${sessionCount} 个会话`].filter(Boolean).join(' · ');
  const hidden = shownTasks !== taskCount || shownSessions !== sessionCount;
  const shown = [`${shownTasks} 项任务`, sessionCount > 0 && `${shownSessions} 个会话`].filter(Boolean).join(' · ');
  const filtering = !!search.trim() || conditions.length > 0;
  useLayoutEffect(() => { if (searchOpen) searchInput.current?.focus({ preventScroll: true }); }, [searchOpen]);

  const saveFilters = (key: TaskFilterField, value: string, remove: boolean) =>
    work.setTaskView({ filters: changeTaskFilter(filters, key, remove ? value : undefined, remove ? undefined : value) });
  const current = field && (filters[field] || []);
  const choices = field ? [...options[field], ...(current || []).filter(value => !options[field].some(option => option.value === value))
    .map(value => ({ value, label: value || '未设置', detail: '当前范围无此候选项' }))] : [];
  const clearFilters = () => work.setTaskView({ filters: {} });

  const bar = <div className={styles.bar} role="group" aria-label="任务视图工具栏">
      <div className={styles.summary}>
        <output className={styles.count} aria-live="polite" title={scopeName + ' · ' + (hidden ? '显示 ' + shown + ' / ' : '') + (filtering ? '匹配 ' : '共 ') + count}>
          {hidden ? shown : (filtering ? '匹配 ' : '') + count}
          {hidden && <small> / {count}</small>}
        </output>
      </div>
      <WorkSearchField id={id + '-search'} className={styles.search} data-open={searchExpanded}
        clear={search ? () => { setSearchOpen(true); work.setTaskView({ search: '' }); } : undefined} clearLabel="清除任务搜索"
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== 'Escape' || !searchExpanded || !searchToggle.current?.getClientRects().length) return;
          event.preventDefault();
          setSearchOpen(false);
          searchToggle.current.focus();
        }}>
        <input ref={searchInput} type="search" aria-label="搜索任务" placeholder="搜索任务" value={search}
          onChange={event => work.setTaskView({ search: event.target.value })} />
      </WorkSearchField>
      <div className={styles.viewControls}>
        <WorkIconButton ref={searchToggle} icon="search" label="展开任务搜索" className={`${styles.control} ${styles.searchToggle}`}
          data-active={!!search || undefined} aria-expanded={searchExpanded} aria-controls={id + '-search'}
          onClick={() => setSearchOpen(!searchExpanded)} />
        <WorkButton ref={filterTrigger} icon="filter" aria-label="筛选" className={styles.control} aria-haspopup="dialog"
          aria-expanded={filterOpen} data-active={!!conditions.length || undefined}
          popoverTarget={filterId} onClick={() => setField(undefined)}>
          <span>筛选</span>{conditions.length > 0 && <small>{conditions.length}</small>}
        </WorkButton>
        <WorkButton icon="settings" aria-label="显示" className={styles.control} aria-haspopup="dialog" aria-expanded={displayOpen} popoverTarget={displayId}>
          <span>显示</span>
        </WorkButton>
        {inspector && <WorkIconButton icon="panel-left" label="项目检视栏" aria-expanded={inspector.open}
          className={styles.control} data-active={inspector.open || undefined} onClick={inspector.toggle} />}
      </div>
      <WorkButton icon="add" variant="primary" aria-label="手动新建任务" className={styles.control} aria-haspopup="dialog" onClick={() => work.createItem()}>
        <span>新建任务</span>
      </WorkButton>
    </div>;

  return <>
    {host ? createPortal(bar, host) : bar}
    {conditions.length > 0 && <div className={styles.conditions} aria-label="已生效的筛选" role="group">
      {conditions.map(({ key, value, label, detail }) => {
        const accessibleValue = label + (detail ? ' · ' + detail : '');
        return <div key={JSON.stringify([key, value])} className={styles.condition}>
          <button type="button" className={styles.conditionValue} aria-haspopup="dialog" popoverTarget={filterId}
            popoverTargetAction="show" title={taskFilterLabels[key] + ' · ' + accessibleValue}
            aria-label={`修改${taskFilterLabels[key]}筛选「${accessibleValue}」`} onClick={() => setField(key)}>
            <span>{taskFilterLabels[key]}</span><strong>{label}</strong>{detail && <small>{detail}</small>}
          </button>
          <IconButton className={styles.removeCondition} label={`移除${taskFilterLabels[key]}筛选「${accessibleValue}」`}
            onClick={() => { saveFilters(key, value, true); filterTrigger.current?.focus({ preventScroll: true }); }}>
            <WorkIcon name="close" width="12" height="12" />
          </IconButton>
        </div>;
      })}
      <button type="button" className={styles.clear} onClick={() => { clearFilters(); filterTrigger.current?.focus({ preventScroll: true }); }}>清除筛选</button>
    </div>}
    <WorkPopover id={filterId} label="筛选任务" width={248} className={styles.filterMenu} onOpenChange={setFilterOpen} fallbackFocus={() => filterTrigger.current}>
      {filterOpen && (field ? <>
        <div className={styles.filterHeading}>
          <WorkIconButton icon="back" compact label="返回筛选字段" onClick={() => setField(undefined)} />
          <strong>{taskFilterLabels[field]}</strong>
        </div>
        <WorkChoiceList key={field} label={taskFilterLabels[field]} options={choices} selected={current || []} multiple
          searchLabel={field === 'projectId' || field === 'labels' || field === 'assignee' || choices.length > 8 ? '搜索' + taskFilterLabels[field] : undefined}
          onSelect={value => saveFilters(field, value, filters[field]?.includes(value) ?? false)} />
      </> : <>
        <WorkChoiceList label="筛选字段" searchLabel="搜索筛选字段" drillDown
          options={fields.map(key => ({ value: key, label: taskFilterLabels[key], icon: <WorkIcon name={filterIcons[key]} width="14" height="14" /> }))}
          onSelect={setField} />
        {!!conditions.length && <div className={styles.filterFooter}>
          <button type="button" className={styles.popoverButton} onClick={event => {
            event.currentTarget.closest('[popover]')?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
            clearFilters();
          }}>清除筛选</button>
        </div>}
      </>)}
    </WorkPopover>
    <WorkPopover id={displayId} label="显示设置" width={284} className={styles.displayMenu} onOpenChange={open => {
      setDisplayOpen(open);
      if (!open) setDisplaySetting(undefined);
    }} initialFocus='[role="radio"][aria-checked="true"]'>
      <TaskDisplayMenu work={work} filtering={filtering} field={displaySetting} selectField={setDisplaySetting}
        dismiss={() => document.getElementById(displayId)?.hidePopover()} />
      {selection && !displaySetting && <WorkButton onClick={() => {
        selection.toggle();
        document.getElementById(displayId)?.hidePopover();
      }}>{selection.active ? '退出多选' : '选择任务'}</WorkButton>}
    </WorkPopover>
  </>;
}

function TaskDisplayMenu({ work, filtering, dismiss, field, selectField }: {
  work: WorkModel; filtering: boolean; dismiss: () => void;
  field?: DisplaySetting; selectField: (field?: DisplaySetting) => void;
}) {
  const { display } = work.taskView;
  const { grouping, showEmptyGroups } = taskViewPresentation(display, work.projectId, filtering);
  const hasProjectContext = !!work.projectId || grouping === 'project';
  const manual = display.sort === 'manual';
  const settings = {
    group: { label: '分组依据', value: display.group, options: groupChoices, disabled: false,
      change: (value: string) => work.setTaskDisplay({ group: value as TaskDisplay['group'] }) },
    sort: { label: '排序依据', value: display.sort, options: orderChoices, disabled: false,
      change: (value: string) => work.setTaskDisplay({ sort: value as TaskDisplay['sort'] }) },
    direction: { label: '排序方向', value: display.direction ?? (display.sort === 'updated' ? 'desc' : 'asc'), options: orderDirections, disabled: manual,
      change: (value: string) => work.setTaskDisplay({ direction: value as TaskDisplay['direction'] }) },
  };
  const openFrom = useRef<HTMLElement | null>(null);
  const closeField = () => {
    selectField(undefined);
    requestAnimationFrame(() => openFrom.current?.querySelector<HTMLElement>('[data-display-setting="' + field + '"] button')?.focus());
  };
  if (field) {
    const { label, value, options, change } = settings[field];
    return <div>
      <div className={styles.filterHeading}><WorkIconButton icon="back" compact label="返回显示设置" onClick={closeField} /><strong>{label}</strong></div>
      <WorkChoiceList label={label} options={options} selected={[value]} onSelect={next => { change(next); closeField(); }} />
    </div>;
  }
  return <>
    <WorkViewSwitch value={display.layout} onChange={value => work.setTaskLayout(value)} />
    <div className={styles.displaySection}>
      {(Object.keys(settings) as DisplaySetting[]).map(key => {
        const { label, value, options, disabled, change } = settings[key];
        return <div key={key} className={styles.setting} data-display-setting={key}><span>{label}</span>
          <WorkFieldPicker label={label} value={value} options={options} disabled={disabled} width={displayChoiceWidth} onChange={change}
            onClick={event => {
              const popup = event.currentTarget.closest<HTMLElement>('[popover]');
              const boundary = popup?.closest<HTMLElement>('[data-work-popover-boundary]');
              if (!popup || !boundary) return;
              const menu = popup.getBoundingClientRect();
              const area = boundary.getBoundingClientRect();
              if (Math.max(menu.left - area.left, area.right - menu.right) >= displayChoiceWidth + 8) return;
              event.preventDefault();
              openFrom.current = popup;
              selectField(key);
            }} />
        </div>;
      })}
      <label className={styles.check}><input type="checkbox" checked={manual}
        onChange={event => work.setTaskDisplay({ sort: event.target.checked ? 'manual' : 'updated' })} />手动排序</label>
    </div>
    <fieldset className={styles.displayOptions}><legend>显示任务</legend>
      {(Object.keys(displayOptions) as (keyof typeof displayOptions)[]).map(key => <label className={styles.check} key={key}>
        <input type="checkbox" checked={key === 'showEmptyGroups' ? showEmptyGroups : display[key] !== false}
          disabled={key === 'showEmptyGroups' && grouping === 'none'}
          onChange={event => work.setTaskDisplay({ [key]: event.target.checked })} />{displayOptions[key]}
      </label>)}
    </fieldset>
    <fieldset className={styles.displayOptions}><legend>显示属性</legend>
      {displayFields.map(field => <label className={styles.check} key={field}>
        <input type="checkbox" checked={showTaskField(display, field, hasProjectContext)}
          onChange={event => work.setTaskDisplay({ fields: { ...display.fields, [field]: event.target.checked } })} />{taskDisplayLabels[field]}
      </label>)}
      <label className={styles.check}><input type="checkbox" checked={!!display.nested}
        onChange={event => work.setTaskDisplay({ nested: event.target.checked })} />按父子项排列</label>
    </fieldset>
    <TaskSavedViews work={work} dismiss={dismiss} />
  </>;
}

function TaskSavedViews({ work, dismiss }: { work: WorkModel; dismiss: () => void }) {
  const saved = work.savedTaskView;
  const dirty = saved && !sameTaskView(work.taskView, saved.settings);
  const [naming, setNaming] = useState<'new' | 'rename'>();
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const save = (name: string) => {
    try {
      if (naming === 'rename' && saved) work.manageSavedTaskView(saved.name, 'rename', name);
      else work.saveTaskView(name);
      setNaming(undefined);
      setName('');
      setError('');
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  const submit = (event: FormEvent) => { event.preventDefault(); save(name); };
  return <section className={styles.savedViews} aria-label="保存视图">
    {work.savedTaskViews.length > 0 && <div className={styles.setting}><span>当前视图</span>
      <WorkFieldPicker label="当前视图" value={work.activeSavedTaskView}
        options={[{ value: '', label: '临时视图' }, ...work.savedTaskViews.map(view => ({ value: view.name, label: view.name }))]}
        onChange={value => {
          const next = work.savedTaskViews.find(row => row.name === value);
          if (next) work.openSavedTaskView(next);
          else work.selectProject(work.projectId);
          dismiss();
        }} />
    </div>}
    {saved && <div className={styles.savedStatus}>
      <span role="status">{dirty ? '有未保存修改' : '已保存'}</span>
      <button type="button" className={styles.popoverButton} onClick={() => { setName(saved.name); setNaming('rename'); }}>重命名视图</button>
      <button type="button" className={styles.popoverButton}
        onClick={() => work.manageSavedTaskView(saved.name, 'pin')}>{saved.pinned ? '取消固定视图' : '固定视图'}</button>
      <button type="button" className={styles.popoverButton} onClick={() => {
        work.manageSavedTaskView(saved.name, 'remove');
        setNaming(undefined);
      }}>删除视图</button>
      {dirty && <>
        <button type="button" className={styles.popoverButton} onClick={() => work.restoreSavedTaskView()}>还原</button>
        <button type="button" className={styles.popoverButton} onClick={() => save(saved.name)}>保存更改</button>
      </>}
    </div>}
    {naming ? <form className={styles.saveViewForm} onSubmit={submit}>
      <input className={workStyles.textField} autoFocus aria-label="视图名称" placeholder="视图名称" value={name} maxLength={60}
        onChange={event => setName(event.target.value)} onKeyDown={event => {
          if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
        }} />
      <button type="submit" aria-label="保存视图" className={styles.popoverButton} disabled={!name.trim()}>保存</button>
      <WorkIconButton icon="close" compact label="取消保存视图" onClick={() => { setNaming(undefined); setError(''); }} />
    </form> : <button type="button" className={styles.popoverButton} onClick={() => setNaming('new')}>
      {saved ? '保存为新视图' : '保存当前视图'}
    </button>}
    {error && <p role="alert" className={styles.saveError}>{error}</p>}
  </section>;
}
