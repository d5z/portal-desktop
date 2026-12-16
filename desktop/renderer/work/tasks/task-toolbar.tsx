import { localized } from '../../../shared/i18n';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { createPortal } from 'react-dom';
import { useId, useState, type ComponentProps } from 'react';
import { IconButton } from '../../shared/components/icon-button';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import {
  changeTaskFilter,
  showTaskField,
  taskDisplayLabels,
  taskFilterLabels,
  taskGroupLabels,
  taskProjectOptions,
  taskSortLabels,
  taskViewPresentation,
  type SavedTaskView,
  type TaskDisplay,
  type TaskDisplayField,
  type TaskFilterField,
  type TaskFilterOptions,
} from '../models/task-view';
import { WorkMenuSetting, WorkPopover } from '../components/picker';
import { WorkFilterButton, WorkFilterMenu, useWorkFilterMenu } from '../components/filter-menu';
import { workStageChoices } from './task-row';
import { WorkViewSwitch, WorkButton, WorkIconButton } from '../components/controls';
import styles from './task-toolbar.module.scss';
import { WorkLabelMark } from './task-labels';

const filterFields = Object.keys(taskFilterLabels) as TaskFilterField[];
const filterIcons: Record<TaskFilterField, WorkIconName> = {
  projectId: 'project',
  goal: 'goal',
  stage: 'task',
  lifecycle: 'time',
  priority: 'priority',
  labels: 'tag',
  dueDate: 'deadline',
};
const displayFields = Object.keys(taskDisplayLabels) as TaskDisplayField[];
const displayOptions = localized(
  () =>
    ({
      showDone: t('completedTasks'),
      showCancelled: t('cancelledTasks'),
      showEmptyGroups: t('emptyGroups'),
    }) as const,
);
const groupChoices = localized(() =>
  Object.entries(taskGroupLabels).map(([value, label]) => ({ value, label })),
);
const orderChoices = localized(() =>
  Object.entries(taskSortLabels).map(([value, label]) => ({ value, label })),
);

export function WorkTaskViewsMenu({
  views,
  active,
  openView,
  newView,
  saveView,
  viewMenu,
}: {
  views: SavedTaskView[];
  active?: string;
  openView: (view: SavedTaskView) => void;
  newView: () => void;
  saveView?: () => void;
  viewMenu: (
    view: SavedTaskView,
  ) => Pick<
    ComponentProps<'button'>,
    'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'
  >;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const close = () => document.getElementById(id)?.hidePopover();
  return (
    <>
      <WorkIconButton
        icon="views"
        compact
        label={t('views')}
        aria-haspopup="dialog"
        aria-expanded={open}
        popoverTarget={id}
      />
      <WorkPopover
        id={id}
        label={t('views')}
        width={286}
        align="end"
        className={styles.savedViewsMenu}
        onOpenChange={setOpen}
        initialFocus="button"
      >
        <div className={styles.savedViewEntries}>
          {views.map((view) => {
            const menu = viewMenu(view);
            return (
              <div
                key={view.id}
                className={styles.savedViewEntry}
                data-active={active === view.id || undefined}
              >
                <button
                  type="button"
                  title={view.name}
                  className={styles.savedViewOption}
                  {...menu}
                  onClick={() => {
                    close();
                    openView(view);
                  }}
                >
                  <WorkIcon
                    name={view.settings.display.layout === 'board' ? 'board' : 'list'}
                    width="14"
                    height="14"
                  />
                  <span>{view.name}</span>
                </button>
                <WorkIconButton
                  icon="more"
                  compact
                  label={t('savedViewActions', { name: view.name })}
                  {...menu}
                  onClick={menu.onContextMenu}
                />
              </div>
            );
          })}
        </div>
        <footer className={styles.savedViewActions}>
          <button
            type="button"
            className={styles.savedViewOption}
            onClick={() => {
              close();
              newView();
            }}
          >
            <WorkIcon name="add" width="14" height="14" />
            {t('newView')}
          </button>
          {saveView && (
            <button
              type="button"
              className={styles.savedViewOption}
              onClick={() => {
                close();
                saveView();
              }}
            >
              <WorkIcon name="list" width="14" height="14" />
              {t('saveCurrentView')}
            </button>
          )}
        </footer>
      </WorkPopover>
    </>
  );
}

export function WorkTaskViewEditor({ work }: { work: WorkModel }) {
  const draft = work.views.draft;
  if (!draft) return null;
  const { name, description, projectId } = draft.definition;
  const projects = taskProjectOptions(work.projects);
  return (
    <form
      className={styles.viewEditor}
      aria-label={draft.viewId ? t('editView') : t('newView')}
      onSubmit={(event) => {
        event.preventDefault();
        work.views.saveDraft();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229))
          event.preventDefault();
      }}
    >
      <div className={styles.viewEditorHeading}>
        <input
          type="text"
          autoFocus
          aria-label={t('viewName')}
          placeholder={t('viewName')}
          required
          maxLength={60}
          value={name}
          onChange={(event) => work.views.updateDraft({ name: event.target.value })}
        />
        <div>
          <WorkButton compact onClick={() => work.views.cancelDraft()}>
            {commonText('cancel')}
          </WorkButton>
          <WorkButton compact type="submit" variant="primary" disabled={!name.trim()}>
            {draft.viewId ? t('saveViewChanges') : t('createView')}
          </WorkButton>
        </div>
      </div>
      <input
        type="text"
        aria-label={t('descriptionOptional')}
        placeholder={t('viewDescriptionPlaceholder')}
        value={description}
        maxLength={1000}
        onChange={(event) => work.views.updateDraft({ description: event.target.value })}
      />
      <label className={styles.viewScope}>
        {t('taskScope')}
        <select
          aria-label={t('taskScope')}
          value={projectId}
          onChange={(event) => work.views.setScope(event.target.value)}
        >
          <option value="">{t('allTasks')}</option>
          <option value="unassigned">{t('unassigned')}</option>
          {projectId &&
            projectId !== 'unassigned' &&
            !projects.some((project) => project.value === projectId) && (
              <option value={projectId}>{t('projectNotSynced')}</option>
            )}
          {projects.map((project) => (
            <option key={project.value} value={project.value}>
              {project.label}
              {project.detail ? ' · ' + project.detail : ''}
            </option>
          ))}
        </select>
      </label>
      {work.views.error && (
        <p className={styles.viewError} role="alert">
          {work.views.error}
        </p>
      )}
    </form>
  );
}

export function WorkTaskToolbar({
  work,
  options,
  host,
}: {
  work: WorkModel;
  options: TaskFilterOptions;
  host?: HTMLDivElement | null;
}) {
  const { search, filters } = work.views.current;
  const base = work.views.savedSettings;
  const editing = !!work.views.draft;
  const [saveError, setSaveError] = useState('');
  const id = useId();
  const filterMenu = useWorkFilterMenu<TaskFilterField>();
  const displayId = id + '-display';
  const saveId = id + '-save';
  const [displayOpen, setDisplayOpen] = useState(false);
  const fields = filterFields.filter((key) => options[key].length || filters[key]?.length);
  const conditions = fields.flatMap((key) =>
    (filters[key] || []).map((value) => {
      const option = options[key].find((row) => row.value === value);
      return { key, value, label: option?.label ?? (value || t('notSet')), detail: option?.detail };
    }),
  );
  const savedConditions = filterFields.flatMap((key) =>
    (base?.filters[key] || []).map((value) => ({
      key,
      value,
      label: options[key].find((option) => option.value === value)?.label ?? (value || t('notSet')),
    })),
  );
  const filtering =
    !!search.trim() || !!base?.search || conditions.length > 0 || savedConditions.length > 0;
  const saveActions = !editing && (conditions.length > 0 || (!!base && work.views.hasChanges));
  const doSave = (mode: 'create' | 'update') => {
    document.getElementById(saveId)?.hidePopover();
    setSaveError('');
    if (mode === 'create') work.views.start('current');
    else {
      try {
        work.views.saveCurrent();
      } catch (error) {
        setSaveError((error as Error).message);
      }
    }
  };

  const saveFilters = (key: TaskFilterField, value: string, remove: boolean) => {
    setSaveError('');
    work.views.update({
      filters: changeTaskFilter(
        filters,
        key,
        remove ? value : undefined,
        remove ? undefined : value,
      ),
    });
  };
  const clearFilters = () => {
    setSaveError('');
    work.views.update({ filters: {} });
  };
  const clearField = (key: TaskFilterField) => {
    setSaveError('');
    const next = { ...filters };
    delete next[key];
    work.views.update({ filters: next });
  };

  const bar = (
    <div className={styles.bar} role="group" aria-label={t('taskViewToolbar')}>
      <WorkFilterButton
        menu={filterMenu}
        label={t('filter')}
        count={conditions.length + savedConditions.length + Number(!!base?.search)}
        className={styles.control}
      />
      <WorkIconButton
        icon="display"
        label={t('display')}
        compact
        className={styles.control}
        aria-haspopup="dialog"
        aria-expanded={displayOpen}
        popoverTarget={displayId}
      />
    </div>
  );

  return (
    <>
      {host && !editing ? (
        createPortal(bar, host)
      ) : editing ? (
        <div className={styles.draftToolbar}>{bar}</div>
      ) : (
        bar
      )}
      {(conditions.length > 0 || saveActions || search.trim()) && (
        <div className={styles.conditions} aria-label={t('activeFilters')} role="group">
          {search.trim() && (
            <div className={styles.condition}>
              <span className={styles.conditionValue}>
                {t('keyword')} <strong>{search.trim()}</strong>
              </span>
              <IconButton
                className={styles.removeCondition}
                label={t('clearKeyword')}
                onClick={() => work.views.update({ search: '' })}
              >
                <WorkIcon name="close" width="12" height="12" />
              </IconButton>
            </div>
          )}
          {conditions.map(({ key, value, label, detail }) => {
            const accessibleValue = label + (detail ? ' · ' + detail : '');
            return (
              <div key={JSON.stringify([key, value])} className={styles.condition}>
                <button
                  type="button"
                  className={styles.conditionValue}
                  aria-haspopup="dialog"
                  popoverTarget={filterMenu.id}
                  popoverTargetAction="show"
                  title={taskFilterLabels[key] + ' · ' + accessibleValue}
                  aria-label={t('editFilter', { value: taskFilterLabels[key], accessibleValue })}
                  onClick={() => filterMenu.setActiveField({ key, focus: true })}
                >
                  <span>{taskFilterLabels[key]}</span>
                  <strong>{label}</strong>
                </button>
                <IconButton
                  className={styles.removeCondition}
                  label={t('removeFilter', { value: taskFilterLabels[key], accessibleValue })}
                  onClick={() => {
                    saveFilters(key, value, true);
                    filterMenu.trigger.current?.focus({ preventScroll: true });
                  }}
                >
                  <WorkIcon name="close" width="12" height="12" />
                </IconButton>
              </div>
            );
          })}
          {!!conditions.length && (
            <button
              type="button"
              className={styles.clear}
              onClick={() => {
                clearFilters();
                filterMenu.trigger.current?.focus({ preventScroll: true });
              }}
            >
              {base ? t('clearTemporaryFilters') : commonText('clearFilters')}
            </button>
          )}
          {saveActions && (
            <WorkButton
              compact
              className={styles.saveConditions}
              aria-haspopup="dialog"
              popoverTarget={saveId}
            >
              {t('saveView')}
            </WorkButton>
          )}
        </div>
      )}
      {saveError && (
        <p className={styles.viewError} role="alert">
          {saveError}
        </p>
      )}
      {saveActions && (
        <WorkPopover
          id={saveId}
          label={t('saveView')}
          width={192}
          align="end"
          initialFocus="button"
          className={styles.savedViewsMenu}
        >
          {base && (
            <button
              type="button"
              className={styles.savedViewOption}
              onClick={() => doSave('update')}
            >
              {t('saveToCurrentView')}
            </button>
          )}
          <button type="button" className={styles.savedViewOption} onClick={() => doSave('create')}>
            {t('createNewView')}
          </button>
        </WorkPopover>
      )}
      <WorkFilterMenu
        menu={filterMenu}
        label={t('filterTasks')}
        canClear={conditions.length > 0}
        saved={
          base?.search || savedConditions.length ? (
            <div className={styles.savedConditions}>
              <strong>{t('savedConditions')}</strong>
              {base?.search && <span>{t('keywordSearch', { search: base.search })}</span>}
              {savedConditions.map(({ key, value, label }) => (
                <span key={JSON.stringify([key, value])}>
                  {taskFilterLabels[key]} · {label}
                </span>
              ))}
            </div>
          ) : undefined
        }
        clearAll={clearFilters}
        clearField={clearField}
        select={(key, value) => saveFilters(key, value, filters[key]?.includes(value) ?? false)}
        fields={fields.map((key) => {
          const selected = filters[key] || [];
          const choices = [
            ...options[key],
            ...selected
              .filter((value) => !options[key].some((option) => option.value === value))
              .map((value) => ({
                value,
                label: value || t('notSet'),
                detail: t('optionOutsideCurrentScope'),
              })),
          ];
          return {
            key,
            label: taskFilterLabels[key],
            icon: filterIcons[key],
            selected,
            multiple: true,
            choices: choices.map((choice) => ({
              ...choice,
              icon:
                key === 'stage' ? (
                  workStageChoices.find((stage) => stage.value === choice.value)?.icon
                ) : key === 'labels' && choice.value ? (
                  <WorkLabelMark name={choice.value} />
                ) : undefined,
            })),
          };
        })}
      />
      <WorkPopover
        id={displayId}
        label={t('displaySettings')}
        align="end"
        className={styles.displayMenu}
        onOpenChange={setDisplayOpen}
        initialFocus='[role="radio"][aria-checked="true"]'
      >
        <TaskDisplayMenu work={work} filtering={filtering} />
      </WorkPopover>
    </>
  );
}

function TaskDisplayMenu({ work, filtering }: { work: WorkModel; filtering: boolean }) {
  const { display } = work.views.current;
  const { grouping, showEmptyGroups } = taskViewPresentation(
    display,
    work.views.scopeId,
    filtering,
  );
  const hasProjectContext =
    !!work.views.scopeId ||
    grouping === 'project' ||
    work.views.current.filters.projectId?.length === 1 ||
    work.views.savedSettings?.filters.projectId?.length === 1;
  const manual = display.sort === 'manual';
  const direction = display.direction ?? (display.sort === 'updated' ? 'desc' : 'asc');
  const directionLabel = direction === 'asc' ? t('ascending') : t('descending');
  return (
    <>
      <WorkViewSwitch value={display.layout} onChange={(value) => work.views.setLayout(value)} />
      <div className={styles.displaySection}>
        <WorkMenuSetting
          label={t('groupBy')}
          value={display.group}
          options={groupChoices()}
          onChange={(group) => work.views.setDisplay({ group: group as TaskDisplay['group'] })}
        />
        <WorkMenuSetting
          label={t('sortBy')}
          value={display.sort}
          options={orderChoices()}
          onChange={(sort) => work.views.setDisplay({ sort: sort as TaskDisplay['sort'] })}
        >
          {!manual && (
            <WorkIconButton
              compact
              icon="up"
              className={styles.sortDirection}
              label={t('sortDirection', { directionLabel })}
              data-direction={direction}
              onClick={() =>
                work.views.setDisplay({ direction: direction === 'asc' ? 'desc' : 'asc' })
              }
            />
          )}
        </WorkMenuSetting>
      </div>
      <fieldset className={styles.displayOptions}>
        <legend>{t('visibleProperties')}</legend>
        <div className={styles.attributeChips}>
          {displayFields.map((field) => {
            const visible = showTaskField(display, field, hasProjectContext);
            return (
              <button
                type="button"
                key={field}
                aria-pressed={visible}
                onClick={() =>
                  work.views.setDisplay({ fields: { ...display.fields, [field]: !visible } })
                }
              >
                <WorkIcon name={visible ? 'check' : 'add'} width="12" height="12" />
                {taskDisplayLabels[field]}
              </button>
            );
          })}
        </div>
      </fieldset>
      <fieldset className={styles.displayOptions}>
        <legend>{t('visibility')}</legend>
        {(Object.keys(displayOptions()) as (keyof ReturnType<typeof displayOptions>)[]).map(
          (key) => (
            <label className={styles.switch} key={key}>
              {displayOptions()[key]}
              <input
                type="checkbox"
                role="switch"
                checked={key === 'showEmptyGroups' ? showEmptyGroups : display[key] !== false}
                disabled={key === 'showEmptyGroups' && grouping === 'none'}
                onChange={(event) => work.views.setDisplay({ [key]: event.target.checked })}
              />
            </label>
          ),
        )}
        <label className={styles.switch}>
          {t('nestSubtasksUnderParents')}
          <input
            type="checkbox"
            role="switch"
            checked={!!display.nested}
            onChange={(event) => work.views.setDisplay({ nested: event.target.checked })}
          />
        </label>
      </fieldset>
    </>
  );
}
