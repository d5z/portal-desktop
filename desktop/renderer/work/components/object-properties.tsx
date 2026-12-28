import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { listSeparator } from '../../../shared/i18n';
import { useState, type ReactNode } from 'react';
import type { WorkProject } from '../../../shared/work/types';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import { workPriorities, type WorkItem } from '../../../shared/work/domain';
import type { WorkModel } from '../models/work';
import { canSetTaskParent, showTaskField, type TaskDisplay } from '../models/task-view';
import { WorkButton } from './controls';
import { WorkChoiceList, type WorkChoice } from './picker';
import {
  PropertyButtons,
  WorkDateProperty,
  WorkProperties,
  WorkPropertySelect,
  type PropertyActions,
  type WorkProperty,
} from './properties';
import styles from './properties.module.scss';
import { WorkPriorityMark } from '../tasks/stage-mark';
import { TaskAssignmentDirectory } from '../tasks/task-directory';
import { WorkTaskLabelChoices } from '../tasks/task-labels';

const priorities = (Object.keys(workPriorities) as WorkItem['priority'][])
  .reverse()
  .map((value) => ({
    value,
    get label() {
      return value === 'none' ? t('noPriority') : workPriorities[value];
    },
    icon: <WorkPriorityMark priority={value} />,
  }));

export function relationChoices(choices: WorkChoice[], icon: WorkIconName) {
  const counts = new Map<string, number>();
  for (const choice of choices) counts.set(choice.label, (counts.get(choice.label) || 0) + 1);
  return choices.map((choice) => ({
    ...choice,
    detail:
      (counts.get(choice.label) || 0) > 1
        ? [choice.detail, choice.value.slice(-8)].filter(Boolean).join(' · ')
        : choice.detail,
    icon: choice.value ? <WorkIcon name={icon} width="16" height="16" /> : undefined,
  }));
}

export type TaskPropertyColumns = { project: boolean; parent: boolean };

export function WorkTaskProperties({
  item,
  work,
  display,
  compact = false,
  columns,
  projectName,
  parentTitle,
  groupedLabel,
  leading,
  trailing,
  className,
  layout,
  editRequest,
  contextFields = true,
}: {
  item: WorkItem;
  work: WorkModel;
  display?: TaskDisplay;
  compact?: boolean;
  projectName?: string;
  parentTitle?: string;
  groupedLabel?: string;
  columns?: TaskPropertyColumns;
  layout?: 'row' | 'facts';
  leading?: ReactNode;
  trailing?: ReactNode;
  className?: string;
  editRequest?: { field: 'goals' | 'projectId' };
  contextFields?: boolean;
}) {
  const editable = item.id.startsWith('work_');
  const dueDateLabel = t('due');
  const shown = (field: 'priority' | 'labels' | 'dueDate') =>
    !compact || !!(display && showTaskField(display, field, false));
  const projects = work.projects;
  const items = work.snapshot?.items || [];
  const project = projects.find((row) => row.id === item.projectId);
  const projectTitle =
    project?.name || projectName || (item.projectId ? t('projectNotSynced') : t('noProject'));
  const parent =
    parentTitle ||
    (item.parentId
      ? items.find((row) => row.id === item.parentId)?.title || t('parentTaskNotSynced')
      : undefined);
  const fields: WorkProperty[] = [];

  if (shown('priority'))
    fields.push({
      id: 'priority',
      label: t('priority'),
      icon: 'priority',
      marker: (
        <WorkPriorityMark
          priority={item.priority}
          muted={item.stage === 'done' || item.stage === 'cancelled'}
        />
      ),
      popoverWidth: 168,
      value:
        item.priority === 'none'
          ? undefined
          : t('priorityLabel', { value: workPriorities[item.priority] }),
      placeholder: layout === 'row' ? t('setPriority') : undefined,
      editor: (actions) => (
        <WorkPropertySelect
          label={t('priority')}
          choices={priorities}
          value={item.priority}
          actions={actions}
          onSave={(value) =>
            work.items.updateTaskFields(item, { priority: value as WorkItem['priority'] })
          }
        />
      ),
    });
  if (!compact || projectName || columns?.project) {
    const hasSubtasks = () => items.some((row) => row.parentId === item.id);
    const projectLocked = !!(
      item.parentId ||
      item.workspace ||
      (item.projectId && (item.runIds.length || hasSubtasks()))
    );
    fields.push({
      id: 'projectId',
      label: t('parentProject'),
      icon: 'project',
      value: item.projectId && contextFields ? projectTitle : undefined,
      hint: item.parentId
        ? t('inheritedProject', { projectTitle })
        : projectLocked
          ? t('lockedProject', { projectTitle })
          : undefined,
      editor:
        projectLocked || !projects.length
          ? undefined
          : (actions) => {
              const moveSubtasks = !item.projectId && hasSubtasks();
              return (
                <WorkPropertySelect
                  label={t('parentProject')}
                  search={t('searchProjects')}
                  choices={relationChoices(
                    [
                      { value: '', label: t('noProject') },
                      ...projects.map((row) => ({
                        value: row.id,
                        label: row.name,
                        detail: row.directory || undefined,
                      })),
                    ],
                    'project',
                  )}
                  value={item.projectId}
                  context={
                    <>
                      {moveSubtasks
                        ? t('subtasksMoveWithTheTask')
                        : t('currentProject', { projectTitle })}
                      <TaskAssignmentDirectory item={item} hasSubtasks={moveSubtasks} />
                    </>
                  }
                  actions={actions}
                  onSave={(projectId) => work.items.updateTaskFields(item, { projectId })}
                />
              );
            },
    });
  }
  if (!compact || parentTitle || columns?.parent)
    fields.push({
      id: 'parentId',
      label: t('parentTask'),
      icon: 'task',
      value: contextFields ? parent : undefined,
      editor: (actions) => {
        const byId = new Map(items.map((row) => [row.id, row]));
        const candidates = items.filter(
          (row) => row.id === item.parentId || canSetTaskParent(item, row, byId),
        );
        return (
          <WorkPropertySelect
            label={t('parentTask')}
            search={t('searchParentTasks')}
            context={
              parent
                ? t('currentParentTaskParent', { parent })
                : t('availableInProjecttitle', { projectTitle })
            }
            choices={relationChoices(
              [
                { value: '', label: item.parentId ? t('removeParent') : t('noParentTask') },
                ...candidates.map((row) => ({
                  value: row.id,
                  label: row.title,
                  detail: byId.get(row.parentId)?.title,
                })),
              ],
              'task',
            )}
            value={item.parentId}
            actions={actions}
            onSave={(parentId) => work.items.updateTaskFields(item, { parentId })}
          />
        );
      },
    });
  if (!compact && work.goals.length) {
    const linked = work.goals.filter((goal) => item.goalIds?.includes(goal.id));
    fields.push({
      id: 'goals',
      label: t('supportedGoals'),
      icon: 'goal',
      value: linked[0]?.title,
      count: Math.max(0, linked.length - 1),
      hint: linked.map((goal) => goal.title).join(listSeparator),
      editor: (actions) => <TaskGoalChoices work={work} itemId={item.id} actions={actions} />,
    });
  }
  if (shown('dueDate')) {
    const date = item.dueDate;
    const overdue =
      !!date &&
      item.stage !== 'done' &&
      item.stage !== 'cancelled' &&
      new Date(date + 'T23:59:59.999').getTime() < Date.now();
    fields.push({
      id: 'dueDate',
      label: dueDateLabel,
      icon: 'deadline',
      popoverWidth: 284,
      overdue,
      marker: (
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M3.5 14V3h8.5l-2 2.7 2 2.8H3.5" />
        </svg>
      ),
      displayValue:
        layout === 'row' && date
          ? date.slice(5).split('-').map(Number).join('/')
          : layout === 'facts'
            ? date
            : undefined,
      value: date
        ? (compact ? '' : dueDateLabel + ' ') +
          date +
          (overdue && !columns ? t('overdueSuffix') : '')
        : undefined,
      hint: overdue && columns ? t('dateOverdue', { date }) : undefined,
      editor: (actions) => (
        <WorkDateProperty
          label={dueDateLabel}
          value={date || ''}
          actions={actions}
          onSave={(value) => work.items.updateTaskFields(item, { dueDate: value })}
        />
      ),
    });
  }
  if (shown('labels')) {
    const labels = groupedLabel
      ? item.labels.filter((label) => label !== groupedLabel)
      : item.labels;
    fields.push({
      id: 'labels',
      label: t('labels'),
      icon: 'tag',
      value: labels[0],
      hint: item.labels.join(listSeparator),
      labels,
      editor: (actions) => <TaskLabelChoices item={item} work={work} actions={actions} />,
    });
  }
  return (
    <WorkProperties
      label={t('taskProperties')}
      className={className}
      fields={editable ? fields : fields.map((field) => ({ ...field, editor: undefined }))}
      compact={compact}
      layout={layout}
      leading={leading}
      trailing={trailing}
      editRequest={editRequest}
    />
  );
}

function TaskLabelChoices({
  item,
  work,
  actions,
}: {
  item: WorkItem;
  work: WorkModel;
  actions: PropertyActions;
}) {
  const [labels, setLabels] = useState(item.labels);
  const changed =
    labels.length !== item.labels.length || labels.some((label) => !item.labels.includes(label));
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (changed) actions.save(() => work.items.updateTaskFields(item, { labels }));
      }}
    >
      <WorkTaskLabelChoices
        items={work.snapshot?.items ?? [item]}
        labels={labels}
        busy={actions.busy}
        autoFocus={actions.autoFocus}
        onSelect={(_name, next) => setLabels(next)}
      />
      <PropertyButtons actions={actions} changed={changed} />
    </form>
  );
}

function TaskGoalChoices({
  work,
  itemId,
  actions,
}: {
  work: WorkModel;
  itemId: string;
  actions: PropertyActions;
}) {
  const current = work.snapshot?.items?.find((item) => item.id === itemId)?.goalIds || [];
  const options = relationChoices(
    work.goals.map((goal) => ({
      value: goal.id,
      label: goal.title,
      action: current.includes(goal.id) ? t('unlink') : t('link'),
    })),
    'goal',
  );
  return (
    <>
      <WorkChoiceList
        label={t('supportedGoals')}
        options={options}
        searchLabel={t('searchGoals')}
        multiple
        selected={current}
        busy={actions.busy}
        autoFocus={actions.autoFocus}
        onSelect={(goalId) =>
          actions.save(
            () => work.items.linkTaskGoal(itemId, goalId, !current.includes(goalId)),
            true,
          )
        }
      />
      <div className={styles.actions}>
        <WorkButton compact disabled={actions.busy} onClick={actions.cancel}>
          {commonText('done')}
        </WorkButton>
      </div>
    </>
  );
}

export function WorkProjectProperties({
  project,
  work,
  facts,
}: {
  project: WorkProject;
  work: WorkModel;
  facts?: boolean;
}) {
  const goal = work.goals.find((row) => row.id === project.goalId);
  return (
    <WorkProperties
      label={t('projectProperties')}
      layout={facts ? 'facts' : undefined}
      className={styles.objectStrip}
      fields={
        work.goals.length || project.goalId
          ? [
              {
                id: 'goalId',
                label: t('parentGoal'),
                icon: 'goal',
                value: goal?.title || (project.goalId ? t('goalNotSynced') : undefined),
              },
            ]
          : []
      }
    />
  );
}
