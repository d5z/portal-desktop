import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { localeTag } from '../../../shared/i18n';
import * as Collapsible from '@radix-ui/react-collapsible';
import { useId, useRef, useState, type ReactNode, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import type { WorkGoal } from '../../../shared/work/domain';
import { EmptyResults } from '../../shared/components/empty-results';
import { WorkIconButton } from '../components/controls';
import { WorkFieldPicker, WorkMenuSetting, WorkPopover } from '../components/picker';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import { goalStateLabel, goalWork } from '../models/goal-view';
import { WorkProgressRing } from '../components/progress';
import styles from '../work.module.scss';
import list from './goal-list.module.scss';
import toolbar from '../tasks/task-toolbar.module.scss';

const goalStatuses = ['active', 'done'] as const;
const goalStatusChoices = goalStatuses.map((value) => ({ value, label: goalStateLabel[value] }));

export function GoalStatusPicker({
  work,
  goal,
  description,
  className,
  children,
}: {
  work: WorkModel;
  goal: WorkGoal;
  description: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <WorkFieldPicker
      iconOnly
      className={className}
      label={t('changeStatusOfTitle', { title: goal.title })}
      value={goal.status}
      description={description}
      options={goalStatusChoices}
      width={152}
      onChange={(status) => work.saveGoal(goal.id, { status }, goal.version)}
    >
      {children}
    </WorkFieldPicker>
  );
}

export function WorkGoalList({
  work,
  host,
  menu,
  planWithBeing,
}: {
  planWithBeing: () => void;
  work: WorkModel;
  host?: HTMLDivElement | null;
  menu: (
    goal: WorkGoal,
  ) => Pick<
    ComponentProps<'button'>,
    'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'
  >;
}) {
  const panel = useRef<HTMLElement>(null);
  const [displayOpen, setDisplayOpen] = useState(false);
  const displayId = useId();
  const { filter, sort, group } = work.goalList;
  const update = (fields: Partial<WorkModel['goalList']>) => {
    Object.assign(work.goalList, fields);
    work.changed();
  };
  const visible = work.goals
    .filter((goal) => filter === 'all' || (goal.status === 'active') === (filter === 'active'))
    .sort(
      (a, b) =>
        Number(b.status === 'active') - Number(a.status === 'active') ||
        (sort === 'name' ? a.title.localeCompare(b.title, localeTag) : b.updatedAt - a.updatedAt),
    );
  const groups = group
    ? goalStatuses
        .map((status) => ({
          label: goalStateLabel[status],
          rows: visible.filter((goal) => goal.status === status),
        }))
        .filter((section) => section.rows.length)
    : [{ label: '', rows: visible }];
  const renderRows = (rows: WorkGoal[]) => (
    <ul className={list.rows}>
      {rows.map((goal) => {
        const { progress } = goalWork(goal.id, work.projects, work.snapshot?.items || []);
        const actions = menu(goal);
        return (
          <li
            className={list.row}
            key={goal.id}
            data-work-goal={goal.id}
            data-described={!!goal.outcome || undefined}
          >
            <GoalStatusPicker
              work={work}
              goal={goal}
              description={progress.label}
              className={list.state}
            >
              <WorkProgressRing
                size={20}
                fraction={progress.denominator ? progress.completed / progress.denominator : 0}
                checked={goal.status === 'done'}
              />
            </GoalStatusPicker>
            <button
              type="button"
              className={list.identity}
              aria-labelledby={goal.id + '-title'}
              {...actions}
              onClick={() => {
                const { scrollTop, scrollLeft } = panel.current!;
                work.viewScroll.set(work.viewKey + ':page', { top: scrollTop, left: scrollLeft });
                work.openGoals(goal.id);
              }}
            >
              <span className={list.name}>
                <strong id={goal.id + '-title'} title={goal.title}>
                  {goal.title}
                </strong>
                {goal.outcome && (
                  <span className={list.description} title={goal.outcome}>
                    {goal.outcome}
                  </span>
                )}
              </span>
            </button>
            <WorkIconButton
              className={list.more}
              icon="more"
              compact
              label={t('goalActionsForTitle', { title: goal.title })}
              title={t('goalActions')}
              {...actions}
              onClick={actions.onContextMenu}
            />
          </li>
        );
      })}
    </ul>
  );

  const tools = (
    <div className={toolbar.bar} role="group" aria-label={t('goalViewToolbar')}>
      <WorkFieldPicker
        filterButton
        className={toolbar.control}
        label={t('filterByGoalStatus')}
        value={filter}
        active={filter !== 'active'}
        onChange={(value) => update({ filter: value })}
        options={[
          { value: 'active', label: t('incomplete') },
          { value: 'closed', label: t('closed') },
          { value: 'all', label: commonText('allStatuses') },
        ]}
      />
      <WorkIconButton
        icon="display"
        compact
        className={toolbar.control}
        label={t('goalDisplayOptions')}
        aria-haspopup="dialog"
        aria-expanded={displayOpen}
        popoverTarget={displayId}
      />
      <WorkIconButton
        icon="add"
        compact
        label={t('newGoal')}
        aria-haspopup="dialog"
        onClick={() => work.createGoal()}
      />
    </div>
  );

  return (
    <section
      className={styles.itemsPanel}
      ref={panel}
      data-work-scroll="page"
      aria-label={t('workGoals')}
    >
      {host ? createPortal(tools, host) : tools}
      <WorkPopover
        label={t('goalDisplayOptions')}
        id={displayId}
        align="end"
        initialFocus="button:enabled"
        className={toolbar.displayMenu}
        onOpenChange={setDisplayOpen}
      >
        <div className={toolbar.displaySection}>
          <WorkMenuSetting
            label={t('groupBy')}
            value={group ? 'state' : ''}
            onChange={(value) => update({ group: value === 'state' })}
            options={[
              { value: '', label: t('noGrouping') },
              { value: 'state', label: t('byStatus') },
            ]}
          />
          <WorkMenuSetting
            label={t('sortBy')}
            value={sort}
            onChange={(value) => update({ sort: value })}
            options={[
              { value: 'updated', label: t('lastUpdated') },
              { value: 'name', label: t('name') },
            ]}
          />
        </div>
      </WorkPopover>
      {visible.length ? (
        <section className={styles.taskGroups} aria-label={t('goals')}>
          {groups.map(({ label, rows }) =>
            label ? (
              <Collapsible.Root
                asChild
                key={label}
                {...work.collapsible('goal-group:' + label, true)}
              >
                <section aria-label={label} className={list.group}>
                  <h2>
                    <Collapsible.Trigger type="button">
                      <WorkIcon name="chevron-right" width="12" height="12" />
                      {label}
                    </Collapsible.Trigger>
                  </h2>
                  <Collapsible.Content>{renderRows(rows)}</Collapsible.Content>
                </section>
              </Collapsible.Root>
            ) : (
              renderRows(rows)
            ),
          )}
        </section>
      ) : work.goals.length ? (
        <EmptyResults
          quiet
          compact
          title={filter === 'active' ? t('noOpenGoals') : t('noClosedGoals')}
          action={{ label: t('viewAllGoals'), onClick: () => update({ filter: 'all' }) }}
        />
      ) : (
        work.snapshot && (
          <EmptyResults
            icon={<WorkIcon name="goal" />}
            title={t('noGoalsYet')}
            description={t('goalsIntro')}
            action={{ label: t('planAGoalWithBeing'), onClick: planWithBeing }}
          />
        )
      )}
    </section>
  );
}
