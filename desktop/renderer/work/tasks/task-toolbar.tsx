import { createPortal } from 'react-dom';
import { useId, useState, type ComponentProps } from 'react';
import { IconButton } from '../../shared/components/icon-button';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import {
  changeTaskFilter, showTaskField, taskDisplayLabels, taskFilterLabels, taskGroupLabels, taskProjectOptions, taskSortLabels, taskViewPresentation,
  type SavedTaskView, type TaskDisplay, type TaskDisplayField, type TaskFilterField, type TaskFilterOptions,
} from '../models/task-view';
import { WorkMenuSetting, WorkPopover } from '../components/picker';
import { WorkFilterButton, WorkFilterMenu, useWorkFilterMenu } from '../components/filter-menu';
import { workStageChoices } from './task-row';
import { WorkViewSwitch } from '../components/view-switch';
import styles from './task-toolbar.module.scss';
import { WorkButton, WorkIconButton } from '../components/button';
import { WorkLabelMark } from './task-labels';

const filterFields = Object.keys(taskFilterLabels) as TaskFilterField[];
const filterIcons: Record<TaskFilterField, WorkIconName> = {
  projectId: 'project', goal: 'goal', stage: 'task', lifecycle: 'time', priority: 'priority', labels: 'tag', dueDate: 'deadline',
};
const displayFields = Object.keys(taskDisplayLabels) as TaskDisplayField[];
const displayOptions = {
  showDone: '已完成任务',
  showCancelled: '已取消任务',
  showEmptyGroups: '空分组',
} as const;
const groupChoices = Object.entries(taskGroupLabels).map(([value, label]) => ({ value, label }));
const orderChoices = Object.entries(taskSortLabels).map(([value, label]) => ({ value, label }));

export function WorkTaskViewsMenu({ views, active, openView, newView, saveView, viewMenu }: {
  views: SavedTaskView[];
  active?: string;
  openView: (view: SavedTaskView) => void;
  newView: () => void;
  saveView?: () => void;
  viewMenu: (view: SavedTaskView) => Pick<ComponentProps<'button'>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const close = () => document.getElementById(id)?.hidePopover();
  return <>
    <WorkIconButton icon="views" compact label="视图" aria-haspopup="dialog" aria-expanded={open} popoverTarget={id} />
    <WorkPopover id={id} label="视图" width={286} align="end" className={styles.savedViewsMenu}
      onOpenChange={setOpen} initialFocus="button">
      <div className={styles.savedViewEntries}>
        {views.map(view => {
          const menu = viewMenu(view);
          return <div key={view.id} className={styles.savedViewEntry} data-active={active === view.id || undefined}>
            <button type="button" title={view.name} className={styles.savedViewOption} {...menu} onClick={() => { close(); openView(view); }}>
              <WorkIcon name={view.settings.display.layout === 'board' ? 'board' : 'list'} width="14" height="14" />
              <span>{view.name}</span>
            </button>
            <WorkIconButton icon="more" compact label={`${view.name} 的视图操作`} {...menu} onClick={menu.onContextMenu} />
          </div>;
        })}
      </div>
      <footer className={styles.savedViewActions}>
        <button type="button" className={styles.savedViewOption} onClick={() => { close(); newView(); }}>
          <WorkIcon name="add" width="14" height="14" />新建视图
        </button>
        {saveView && <button type="button" className={styles.savedViewOption} onClick={() => { close(); saveView(); }}>
          <WorkIcon name="list" width="14" height="14" />保存当前视图
        </button>}
      </footer>
    </WorkPopover>
  </>;
}

export function WorkTaskViewEditor({ work }: { work: WorkModel }) {
  const draft = work.taskViewDraft;
  if (!draft) return null;
  const { name, description, projectId } = draft.definition;
  const projects = taskProjectOptions(work.projects);
  return <form className={styles.viewEditor} aria-label={draft.viewId ? '编辑视图' : '新建视图'}
    onSubmit={event => { event.preventDefault(); work.saveTaskViewDraft(); }}
    onKeyDown={event => { if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault(); }}>
    <div className={styles.viewEditorHeading}>
      <input type="text" autoFocus aria-label="视图名称" placeholder="视图名称" required maxLength={60} value={name}
        onChange={event => work.updateTaskViewDraft({ name: event.target.value })} />
      <div>
        <WorkButton compact onClick={() => work.cancelTaskViewDraft()}>取消</WorkButton>
        <WorkButton compact type="submit" variant="primary" disabled={!name.trim()}>{draft.viewId ? '保存更改' : '创建视图'}</WorkButton>
      </div>
    </div>
    <input type="text" aria-label="描述（可选）" placeholder="添加描述…" value={description} maxLength={1000}
      onChange={event => work.updateTaskViewDraft({ description: event.target.value })} />
    <label className={styles.viewScope}>任务范围
      <select aria-label="任务范围" value={projectId} onChange={event => work.setTaskViewScope(event.target.value)}>
        <option value="">全部任务</option>
        <option value="unassigned">未分配项目</option>
        {projectId && projectId !== 'unassigned' && !projects.some(project => project.value === projectId) &&
          <option value={projectId}>未同步项目</option>}
        {projects.map(project => <option key={project.value} value={project.value}>
          {project.label}{project.detail ? ' · ' + project.detail : ''}
        </option>)}
      </select>
    </label>
    {work.taskViewError && <p className={styles.viewError} role="alert">{work.taskViewError}</p>}
  </form>;
}

export function WorkTaskToolbar({ work, options, host }: {
  work: WorkModel; options: TaskFilterOptions; host?: HTMLDivElement | null;
}) {
  const { search, filters } = work.taskView;
  const base = work.savedTaskSettings;
  const editing = !!work.taskViewDraft;
  const [saveError, setSaveError] = useState('');
  const id = useId();
  const filterMenu = useWorkFilterMenu<TaskFilterField>();
  const displayId = id + '-display';
  const saveId = id + '-save';
  const [displayOpen, setDisplayOpen] = useState(false);
  const fields = filterFields.filter(key => options[key].length || filters[key]?.length);
  const conditions = fields.flatMap(key => (filters[key] || []).map(value => {
    const option = options[key].find(row => row.value === value);
    return { key, value, label: option?.label ?? (value || '未设置'), detail: option?.detail };
  }));
  const savedConditions = filterFields.flatMap(key => (base?.filters[key] || []).map(value => ({
    key, value, label: options[key].find(option => option.value === value)?.label ?? (value || '未设置'),
  })));
  const filtering = !!search.trim() || !!base?.search || conditions.length > 0 || savedConditions.length > 0;
  const saveActions = !editing && (conditions.length > 0 || !!base && work.hasTaskViewChanges);
  const doSave = (mode: 'create' | 'update') => {
    document.getElementById(saveId)?.hidePopover();
    setSaveError('');
    if (mode === 'create') work.startTaskView('current');
    else {
      try { work.saveCurrentTaskView(); }
      catch (error) { setSaveError((error as Error).message); }
    }
  };

  const saveFilters = (key: TaskFilterField, value: string, remove: boolean) => {
    setSaveError('');
    work.setTaskView({ filters: changeTaskFilter(filters, key, remove ? value : undefined, remove ? undefined : value) });
  };
  const clearFilters = () => { setSaveError(''); work.setTaskView({ filters: {} }); };
  const clearField = (key: TaskFilterField) => {
    setSaveError('');
    const next = { ...filters };
    delete next[key];
    work.setTaskView({ filters: next });
  };

  const bar = <div className={styles.bar} role="group" aria-label="任务视图工具栏">
    <WorkFilterButton menu={filterMenu} label="筛选" count={conditions.length + savedConditions.length + Number(!!base?.search)} className={styles.control} />
    <WorkIconButton icon="display" label="显示" compact className={styles.control} aria-haspopup="dialog"
      aria-expanded={displayOpen} popoverTarget={displayId} />
  </div>;

  return <>
    {host && !editing ? createPortal(bar, host) : editing ? <div className={styles.draftToolbar}>{bar}</div> : bar}
    {(conditions.length > 0 || saveActions || search.trim()) && <div className={styles.conditions} aria-label="已生效的筛选" role="group">
      {search.trim() && <div className={styles.condition}>
        <span className={styles.conditionValue}>关键词 <strong>{search.trim()}</strong></span>
        <IconButton className={styles.removeCondition} label="清除关键词" onClick={() => work.setTaskView({ search: '' })}>
          <WorkIcon name="close" width="12" height="12" />
        </IconButton>
      </div>}
      {conditions.map(({ key, value, label, detail }) => {
        const accessibleValue = label + (detail ? ' · ' + detail : '');
        return <div key={JSON.stringify([key, value])} className={styles.condition}>
          <button type="button" className={styles.conditionValue} aria-haspopup="dialog" popoverTarget={filterMenu.id}
            popoverTargetAction="show" title={taskFilterLabels[key] + ' · ' + accessibleValue}
            aria-label={`修改${taskFilterLabels[key]}筛选「${accessibleValue}」`} onClick={() => filterMenu.setActiveField({ key, focus: true })}>
            <span>{taskFilterLabels[key]}</span><strong>{label}</strong>
          </button>
          <IconButton className={styles.removeCondition} label={`移除${taskFilterLabels[key]}筛选「${accessibleValue}」`}
            onClick={() => { saveFilters(key, value, true); filterMenu.trigger.current?.focus({ preventScroll: true }); }}>
            <WorkIcon name="close" width="12" height="12" />
          </IconButton>
        </div>;
      })}
      {!!conditions.length && <button type="button" className={styles.clear} onClick={() => {
        clearFilters(); filterMenu.trigger.current?.focus({ preventScroll: true });
      }}>{base ? '清除临时筛选' : '清除筛选'}</button>}
      {saveActions && <WorkButton compact className={styles.saveConditions} aria-haspopup="dialog" popoverTarget={saveId}>保存视图</WorkButton>}
    </div>}
    {saveError && <p className={styles.viewError} role="alert">{saveError}</p>}
    {saveActions && <WorkPopover id={saveId} label="保存视图" width={192} align="end" initialFocus="button" className={styles.savedViewsMenu}>
      {base && <button type="button" className={styles.savedViewOption} onClick={() => doSave('update')}>保存到当前视图</button>}
      <button type="button" className={styles.savedViewOption} onClick={() => doSave('create')}>创建新视图</button>
    </WorkPopover>}
    <WorkFilterMenu menu={filterMenu} label="筛选任务" canClear={conditions.length > 0} saved={(base?.search || savedConditions.length) ? <div className={styles.savedConditions}>
      <strong>已保存条件</strong>
      {base?.search && <span>关键词 · {base.search}</span>}
      {savedConditions.map(({ key, value, label }) => <span key={JSON.stringify([key, value])}>{taskFilterLabels[key]} · {label}</span>)}
    </div> : undefined} clearAll={clearFilters} clearField={clearField}
      select={(key, value) => saveFilters(key, value, filters[key]?.includes(value) ?? false)}
      fields={fields.map(key => {
        const selected = filters[key] || [];
        const choices = [...options[key], ...selected.filter(value => !options[key].some(option => option.value === value))
          .map(value => ({ value, label: value || '未设置', detail: '当前范围无此候选项' }))];
        return { key, label: taskFilterLabels[key], icon: filterIcons[key], selected, multiple: true,
          choices: choices.map(choice => ({
            ...choice,
            icon: key === 'stage' ? workStageChoices.find(stage => stage.value === choice.value)?.icon
              : key === 'labels' && choice.value ? <WorkLabelMark name={choice.value} /> : undefined,
          })) };
      })} />
    <WorkPopover id={displayId} label="显示设置" align="end" className={styles.displayMenu}
      onOpenChange={setDisplayOpen} initialFocus='[role="radio"][aria-checked="true"]'>
      <TaskDisplayMenu work={work} filtering={filtering} />
    </WorkPopover>
  </>;
}

function TaskDisplayMenu({ work, filtering }: { work: WorkModel; filtering: boolean }) {
  const { display } = work.taskView;
  const { grouping, showEmptyGroups } = taskViewPresentation(display, work.taskScopeId, filtering);
  const hasProjectContext = !!work.taskScopeId || grouping === 'project' || (work.taskView.filters.projectId?.length === 1 || work.savedTaskSettings?.filters.projectId?.length === 1);
  const manual = display.sort === 'manual';
  const direction = display.direction ?? (display.sort === 'updated' ? 'desc' : 'asc');
  const directionLabel = direction === 'asc' ? '升序' : '降序';
  return <>
    <WorkViewSwitch value={display.layout} onChange={value => work.setTaskLayout(value)} />
    <div className={styles.displaySection}>
      <WorkMenuSetting label="分组依据" value={display.group} options={groupChoices}
        onChange={group => work.setTaskDisplay({ group: group as TaskDisplay['group'] })} />
      <WorkMenuSetting label="排序依据" value={display.sort} options={orderChoices}
        onChange={sort => work.setTaskDisplay({ sort: sort as TaskDisplay['sort'] })}>
        {!manual && <WorkIconButton compact icon="up" className={styles.sortDirection} label={`排序方向：${directionLabel}`}
          data-direction={direction} onClick={() => work.setTaskDisplay({ direction: direction === 'asc' ? 'desc' : 'asc' })} />}
      </WorkMenuSetting>
    </div>
    <fieldset className={styles.displayOptions}><legend>显示属性</legend>
      <div className={styles.attributeChips}>{displayFields.map(field => {
        const visible = showTaskField(display, field, hasProjectContext);
        return <button type="button" key={field} aria-pressed={visible}
          onClick={() => work.setTaskDisplay({ fields: { ...display.fields, [field]: !visible } })}>
          <WorkIcon name={visible ? 'check' : 'add'} width="12" height="12" />{taskDisplayLabels[field]}
        </button>;
      })}</div>
    </fieldset>
    <fieldset className={styles.displayOptions}><legend>可见范围</legend>
      {(Object.keys(displayOptions) as (keyof typeof displayOptions)[]).map(key => <label className={styles.switch} key={key}>
        {displayOptions[key]}
        <input type="checkbox" role="switch" checked={key === 'showEmptyGroups' ? showEmptyGroups : display[key] !== false}
          disabled={key === 'showEmptyGroups' && grouping === 'none'}
          onChange={event => work.setTaskDisplay({ [key]: event.target.checked })} />
      </label>)}
      <label className={styles.switch}>按父子项排列<input type="checkbox" role="switch" checked={!!display.nested}
        onChange={event => work.setTaskDisplay({ nested: event.target.checked })} /></label>
    </fieldset>
  </>;
}
