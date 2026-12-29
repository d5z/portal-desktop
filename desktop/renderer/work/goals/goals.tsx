import * as Collapsible from '@radix-ui/react-collapsible';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { useId, useState, type ComponentProps } from 'react';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import {
  workCompletion,
  workGoalEvidence,
  workVerdicts,
  workNeedsAttention,
  workProjectProgress,
  workStages,
  type WorkStage,
  type WorkAttentionEntry,
  type WorkGoal,
  type WorkItem,
} from '../../../shared/work/domain';
import type { SceneTask } from '../../../shared/subagent/tasks';
import type { WorkProject } from '../../../shared/work/types';
import type { WorkModel } from '../models/work';
import { attentionGoals, goalStateLabel, goalWork } from '../models/goal-view';
import { WorkDescription, WorkCriteriaList } from '../components/description';
import { WorkProgress } from '../components/progress';
import { WorkViewSwitch, WorkButton, WorkIconButton } from '../components/controls';
import { WorkTaskRow, type WorkTaskMenu } from '../tasks/task-row';
import { WorkTaskGroups } from '../tasks/task-board';
import { taskFilterOptions, taskGroups } from '../models/task-view';
import { WorkFieldPicker, WorkPopover } from '../components/picker';
import styles from '../work.module.scss';
import { GoalStatusPicker } from './goal-list';
import detail from './goal-details.module.scss';

import { GoalSection } from './goal-section';
import { GoalHistory } from './goal-history';
import { PlanButton } from '../plan/editor';
import { GoalDeliveries } from './goal-deliveries';
import { GoalLinkPicker } from './goal-link-picker';

type MenuProps = Pick<
  ComponentProps<'button'>,
  'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'
>;

export function WorkGoalDetail({
  canOpenSource,
  openSource,
  work,
  goal,
  sceneId,
  projects,
  addProject,
  discuss,
  plan,
  delegate,
  onPlace,
  openArtifact,
  toastError,
  goalMenu,
  projectMenu,
  taskMenu,
  rowRuns,
  attentionById,
}: {
  canOpenSource: (scene: string) => boolean;
  openSource: (scene: string, seq?: number) => void;
  work: WorkModel;
  goal: WorkGoal;
  sceneId: string;
  projects: Array<WorkProject & { items: WorkItem[] }>;
  addProject: (goalId: string) => void;
  discuss: (goal: WorkGoal, stage?: WorkStage) => void;
  plan: (goal: WorkGoal) => void;
  delegate: (project: WorkProject) => void;
  onPlace: (target: PlaceTarget) => void;
  openArtifact: (url: string) => void;
  toastError: (error: unknown) => void;
  goalMenu: MenuProps;
  projectMenu: (
    project: WorkProject,
    actions?: { label: string; icon: WorkIconName; run: () => void }[],
  ) => MenuProps;
  taskMenu: WorkTaskMenu;
  rowRuns: ReadonlyMap<string, SceneTask>;
  attentionById: ReadonlyMap<string, WorkAttentionEntry>;
}) {
  const sourceSceneId = goal.chatSource?.sceneId || goal.sourceSceneId;
  const goalProjects = projects.filter((project) => project.goalId === goal.id);
  const allItems = work.snapshot?.items || [];
  const {
    tasks: goalTasks,
    directTasks,
    progress: completion,
  } = goalWork(goal.id, work.projects, allItems);
  const evidence = workGoalEvidence(goal, goalTasks, allItems);
  const list = work.views.layout === 'list';
  const stage = work.goalTaskStages.get(work.goalId);
  const boardDisplay = { ...work.views.current.display, showDone: true, showCancelled: true };
  const setStage = (value: WorkStage | 'all') => {
    if (value === 'all') work.goalTaskStages.delete(work.goalId);
    else work.goalTaskStages.set(work.goalId, value);
    work.changed();
  };
  const stages = (Object.keys(workStages) as WorkStage[]).filter(
    (value) => value === stage || goalTasks.some((item) => item.stage === value),
  );
  const goalsForTask = attentionGoals(allItems, work.projects);
  const attention = allItems.filter(
    (item) =>
      workNeedsAttention(attentionById.get(item.id) || item, false, allItems) &&
      goalsForTask(item).has(goal.id),
  );
  const visibleDirect = directTasks.filter((item) => !stage || item.stage === stage);
  const addId = useId();
  const displayId = useId();
  const [busy, setBusy] = useState(false);
  const save = async (operation: () => Promise<void>) => {
    setBusy(true);
    try {
      await operation();
    } catch (error) {
      toastError(error);
    } finally {
      setBusy(false);
    }
  };
  const projectNames = new Map(work.projects.map((project) => [project.id, project.name]));
  const titles = new Map(allItems.map((item) => [item.id, item.title]));
  const children = new Map<string, WorkItem[]>();
  for (const item of allItems) {
    if (!item.parentId) continue;
    const siblings = children.get(item.parentId);
    if (siblings) siblings.push(item);
    else children.set(item.parentId, [item]);
  }
  const goalColumns = { project: false, parent: goalTasks.some((item) => !!item.parentId) };
  const showChildren = goalTasks.some((item) => children.has(item.id));
  const hasWork = goalProjects.length > 0 || goalTasks.length > 0;
  const taskTools = !!goalTasks.length && (
    <>
      <WorkFieldPicker
        filterButton
        label={t('filterByTaskStatus')}
        active={!!stage}
        value={stage || 'all'}
        options={[
          { value: 'all' as const, label: commonText('all') },
          ...stages.map((value) => ({ value, label: workStages[value] })),
        ]}
        onChange={setStage}
      />
      <WorkIconButton
        icon="display"
        compact
        label={t('showGoalTasks')}
        aria-haspopup="dialog"
        popoverTarget={displayId}
      />
      <WorkPopover
        id={displayId}
        label={t('showGoalTasks')}
        width={172}
        align="end"
        initialFocus="button[aria-checked='true']"
      >
        <WorkViewSwitch
          value={work.views.layout}
          onChange={(value) => {
            work.views.setLayout(value);
            document.getElementById(displayId)?.hidePopover();
          }}
        />
      </WorkPopover>
    </>
  );
  const renderTask = (item: WorkItem, showProject = false) => (
    <WorkTaskRow
      sceneId={sceneId}
      key={item.id}
      item={item}
      work={work}
      columns={showProject ? { ...goalColumns, project: true } : goalColumns}
      showChildren={showChildren}
      childProgress={children.has(item.id) ? workCompletion(children.get(item.id)!) : undefined}
      projectName={showProject ? projectNames.get(item.projectId) : undefined}
      parentTitle={titles.get(item.parentId)}
      run={rowRuns.get(item.activeRun?.taskId || item.runIds.at(-1) || '')}
      attention={attentionById.get(item.id)}
      menu={taskMenu(item)}
      open={() => work.select(item.id)}
      reportError={toastError}
    />
  );

  return (
    <section
      data-work-scroll="page"
      className={`${styles.itemsPanel} ${styles.goalPanel}`}
      aria-label={t('workGoals')}
    >
      <div className={styles.goalContent}>
        <section className={detail.overview} aria-label={t('goalOverview')}>
          <header className={detail.identity}>
            <GoalStatusPicker
              work={work}
              goal={goal}
              description={completion.label}
              className={detail.status}
            >
              <WorkIcon
                name={goal.status === 'done' ? 'check' : 'goal'}
                width="20"
                height="20"
                role="img"
                aria-hidden={false}
                aria-label={goalStateLabel()[goal.status]}
              />
            </GoalStatusPicker>
            <h2>{goal.title}</h2>
            <WorkIconButton
              icon="edit"
              compact
              label={t('editGoal')}
              aria-haspopup="dialog"
              onClick={() => work.editGoal(goal)}
            />
            <WorkIconButton
              icon="more"
              compact
              label={t('goalActions')}
              {...goalMenu}
              onClick={goalMenu.onContextMenu}
            />
          </header>
          {goal.outcome && (
            <div className={detail.outcome}>
              <WorkDescription label={t('expectedResult')} limit={96} work={work}>
                <section aria-label={t('expectedResult')}>
                  <p>{goal.outcome}</p>
                </section>
              </WorkDescription>
            </div>
          )}
          {!!goal.acceptanceCriteria.length && (
            <section className={detail.criteria} aria-label={t('acceptanceCriteria')}>
              <h3>{t('acceptanceCriteria')}</h3>
              <WorkDescription label={t('acceptanceCriteria')} limit={144} work={work}>
                <WorkCriteriaList
                  label={t('acceptanceCriteria')}
                  values={goal.acceptanceCriteria}
                  evidence={(index) =>
                    evidence[index].length ? (
                      evidence[index].map((check) => (
                        <WorkButton
                          key={check.itemId + ':' + check.index}
                          compact
                          variant="secondary"
                          onClick={() => work.openDelivery(check.itemId, check.resultId)}
                        >
                          {titles.get(check.itemId)} · v{check.deliveryVersion} ·{' '}
                          {workVerdicts[check.verdict]} ·{' '}
                          {check.status === 'confirmed'
                            ? t('goalEvidenceConfirmed')
                            : check.status === 'stale'
                              ? t('goalEvidenceStale')
                              : t('goalEvidencePending')}
                        </WorkButton>
                      ))
                    ) : (
                      <small className={styles.hint}>{t('goalEvidenceMissing')}</small>
                    )
                  }
                />
              </WorkDescription>
            </section>
          )}
        </section>

        <div className={detail.sections}>
          <section className={detail.linkedWork} aria-label={t('linkedWork')}>
            <header className={detail.workHeader}>
              <h3>{t('linkedWork')}</h3>
              {completion.total > 0 && (
                <div className={detail.taskProgress} role="group" aria-label={t('taskProgress')}>
                  <WorkProgress completion={completion} scope="goal" size={20} />
                </div>
              )}
              <div className={detail.projectTools} aria-label={t('goalTasksToolbar')} role="group">
                <PlanButton work={work} target={goal} sceneId={sceneId} />
                {goal.status === 'active' && (
                  <WorkButton
                    compact
                    variant="secondary"
                    icon="add"
                    onClick={() => work.items.createItem({ projectId: '', goalIds: [goal.id] })}
                  >
                    {t('addTask')}
                  </WorkButton>
                )}
                {taskTools}
                <WorkIconButton
                  icon="link"
                  compact
                  variant="secondary"
                  label={t('addRelatedWork')}
                  aria-haspopup="dialog"
                  popoverTarget={addId}
                />
              </div>
            </header>
            <GoalLinkPicker
              work={work}
              addId={addId}
              goalId={goal.id}
              allItems={allItems}
              projectNames={projectNames}
              addProject={addProject}
              busy={busy}
              save={save}
            />
            {!hasWork && goal.status === 'active' && (
              <div className={detail.emptyWork}>
                <p>{t('noLinkedProjectsOrTasksYet')}</p>
                <WorkButton icon="workflow" variant="primary" onClick={() => plan(goal)}>
                  {t('askBeingToCoordinate')}
                </WorkButton>
                <WorkButton variant="secondary" onClick={() => addProject(goal.id)}>
                  {t('newProject')}
                </WorkButton>
              </div>
            )}
            {goal.status === 'active' &&
              completion.completed > 0 &&
              !attention.length &&
              goalTasks.every((item) => item.stage === 'done' || item.stage === 'cancelled') && (
                <div className={detail.emptyWork}>
                  <p>{t('checkGoalBeforeClosing')}</p>
                  <WorkButton
                    variant="primary"
                    icon="check"
                    disabled={busy}
                    onClick={() =>
                      void save(() => work.saveGoal(goal.id, { status: 'done' }, goal.version))
                    }
                  >
                    {t('confirmCompletion')}
                  </WorkButton>
                </div>
              )}
            {goal.status === 'done' && completion.remaining > 0 && (
              <p className={detail.goalNotice}>{t('closedGoalWithOpenTasks')}</p>
            )}
            {!!attention.length && (
              <GoalSection
                work={work}
                title={t('needsAttention')}
                icon="question"
                summary={t('itemCount', { length: attention.length })}
              >
                <ul className={styles.taskList}>
                  {attention.map((item) => renderTask(item, true))}
                </ul>
              </GoalSection>
            )}
            {!!goalProjects.length && (
              <section className={detail.contentSection} aria-label={t('linkProject')}>
                <h3 className={detail.workSubheading}>
                  {t('project')} <small>{goalProjects.length}</small>
                </h3>
                <ul className={detail.projectRows}>
                  {goalProjects.map((project) => {
                    const items = project.items.filter((item) => !stage || item.stage === stage);
                    const progress = workProjectProgress(allItems, project.id);
                    const actions = projectMenu(project, [
                      {
                        label: t('askBeingToPlan'),
                        icon: 'conversation',
                        run: () => delegate(project),
                      },
                    ]);
                    return (
                      <Collapsible.Root
                        asChild
                        key={project.id + ':' + (stage ?? '')}
                        {...work.collapsible(
                          'goal-project:' + project.id + ':' + (stage ?? ''),
                          !!stage,
                        )}
                      >
                        <li className={detail.projectRow}>
                          <button
                            type="button"
                            className={detail.projectName}
                            title={project.name}
                            {...actions}
                            aria-description={
                              progress.total && !progress.denominator ? progress.label : undefined
                            }
                            onClick={() => work.selectProject(project.id)}
                          >
                            <WorkIcon name="project" width="16" height="16" />
                            <span>{project.name}</span>
                            {progress.total > 0 && (
                              <small aria-hidden="true">
                                {t('taskCount', { total: progress.total })}
                              </small>
                            )}
                          </button>
                          <WorkProgress completion={progress} scope="project" iconOnly />
                          {list && !!items.length && (
                            <Collapsible.Trigger asChild>
                              <WorkIconButton
                                className={detail.projectToggle}
                                icon="chevron-right"
                                compact
                                label={t('expandTasksInName', { name: project.name })}
                              />
                            </Collapsible.Trigger>
                          )}
                          <WorkIconButton
                            className={detail.projectMore}
                            icon="more"
                            compact
                            label={t('projectActionsForName', { name: project.name })}
                            {...actions}
                            onClick={actions.onContextMenu}
                          />
                          {list && (
                            <Collapsible.Content className={detail.projectTasks}>
                              <ul
                                className={styles.taskList}
                                aria-label={t('tasksInName', { name: project.name })}
                              >
                                {items.map((item) => renderTask(item))}
                              </ul>
                            </Collapsible.Content>
                          )}
                        </li>
                      </Collapsible.Root>
                    );
                  })}
                </ul>
              </section>
            )}
            {list &&
              (visibleDirect.length > 0 ||
                (goalProjects.length === 0 && directTasks.length > 0)) && (
                <section
                  className={detail.contentSection}
                  aria-label={t('directlySupportingTasks')}
                >
                  <h3 className={detail.workSubheading}>{t('directlyLinkedTasks')}</h3>
                  {!!visibleDirect.length && (
                    <ul className={styles.taskList}>
                      {visibleDirect.map((item) => renderTask(item, true))}
                    </ul>
                  )}
                </section>
              )}
            {!list && !!goalTasks.length && (
              <section className={detail.contentSection} aria-label={t('linkedTaskBoard')}>
                <h3 className={detail.workSubheading}>{t('taskBoard')}</h3>
                <WorkTaskGroups
                  sceneId={sceneId}
                  work={work}
                  grouping="stage"
                  display={boardDisplay}
                  groups={taskGroups(
                    goalTasks.filter((item) => !stage || item.stage === stage),
                    'stage',
                    work.projects,
                    taskFilterOptions(goalTasks, work.projects, ''),
                    '',
                    stage ? { stage: [stage] } : {},
                    boardDisplay,
                  )}
                  showEmptyGroups
                  filtering={!!stage}
                  projectContext={false}
                  busy={busy}
                  open={(row) => work.select(row.id)}
                  menu={taskMenu}
                  rowRuns={rowRuns}
                  attentionById={attentionById}
                  reportError={toastError}
                />
              </section>
            )}
            {stage && !goalTasks.some((item) => item.stage === stage) && (
              <p role="status" className={styles.hint}>
                {t('noTasksWithStatus', { value: workStages[stage] })}
              </p>
            )}
          </section>
          <GoalDeliveries
            work={work}
            goalTasks={goalTasks}
            onPlace={onPlace}
            openArtifact={openArtifact}
          />
          <GoalHistory work={work} goal={goal}>
            <div className={detail.actions}>
              {hasWork && (
                <WorkButton compact variant="secondary" icon="workflow" onClick={() => plan(goal)}>
                  {t('askBeingToCoordinate')}
                </WorkButton>
              )}
              <WorkButton
                compact
                variant="secondary"
                icon="conversation"
                onClick={() => discuss(goal, stage)}
              >
                {t('reviewWithBeing')}
              </WorkButton>
              {sourceSceneId &&
                (canOpenSource(sourceSceneId) ? (
                  <WorkButton
                    compact
                    variant="secondary"
                    onClick={() => openSource(sourceSceneId, goal.chatSource?.seq)}
                  >
                    {goal.chatSource ? t('viewOriginalMessage') : t('openSourceConversation')}
                  </WorkButton>
                ) : (
                  <span>{commonText('sourceUnavailableOnDevice')}</span>
                ))}
            </div>
          </GoalHistory>
        </div>
      </div>
    </section>
  );
}
