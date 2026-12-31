import { workFileTarget } from '../../shared/components/work-artifact-file';
import { localized } from '../../../shared/i18n';
import { t } from '../../locales/work';
import { t as workText } from '../../../shared/locales/work';
import { t as commonText } from '../../shared/locales/common';
import { Dialog } from '../../shared/components/dialog';
import { WorkSearchField, WorkButton, WorkIconButton } from '../components/controls';
import { useId, useRef, useState } from 'react';
import type { SceneTask } from '../../../shared/subagent/tasks';
import type { WorkProject } from '../../../shared/work/types';
import {
  workCompletion,
  workNeedsAttention,
  type WorkAttentionEntry,
  type WorkCompletion,
  type WorkItem,
} from '../../../shared/work/domain';
import { cleanContent } from '../../shared/lib/clean-content';
import { markdownText } from '../../shared/components/markdown';
import { Icon } from '../../shared/icons/icon';
import { LocalFileLink } from '../../shared/components/local-file-link';
import type { WorkModel } from '../models/work';
import { WorkExecutorMark } from '../sessions/executor-mark';
import { WorkPopover } from '../components/picker';
import { WorkTaskRow, type WorkTaskMenu } from '../tasks/task-row';
import { TaskAssignmentDirectory } from '../tasks/task-directory';
import { WorkStageMark } from '../tasks/stage-mark';
import { workResultRows } from '../components/results';
import base from '../work.module.scss';
import styles from './overview.module.scss';

export function WorkProjectOverview({
  project,
  work,
  sceneId,
  attachDirectory,
  openSettings,
  copyDirectory,
  showTasks,
  showResults,
  showResult,
  taskMenu,
  toastError,
  rowRuns,
  attentionById,
}: {
  project: WorkProject;
  work: WorkModel;
  sceneId: string;
  attachDirectory: () => void;
  openSettings: () => void;
  copyDirectory: () => void;
  showTasks: () => void;
  showResults: () => void;
  showResult: (taskId: string, resultId: string) => void;
  taskMenu: WorkTaskMenu;
  toastError: (error: unknown) => void;
  rowRuns: ReadonlyMap<string, SceneTask>;
  attentionById: ReadonlyMap<string, WorkAttentionEntry>;
}) {
  const [filter, selectFilter] = useState<WorkProgressFilter>();
  const settingsId = useId();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const allItems = work.snapshot?.items || [];
  const tasks = allItems.filter((item) => item.projectId === project.id);
  const [organize, setOrganize] = useState<'goal' | 'task'>();
  const [selection, setSelection] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const goalOptions = work.goals.map((goal) => ({
    id: goal.id,
    title: goal.title,
    context: commonText('goal'),
  }));
  const parentIds = new Set(allItems.map((item) => item.parentId));
  const moveOptions = allItems.filter(
    (item) =>
      item.projectId !== project.id &&
      !item.parentId &&
      !item.workspace &&
      (!item.projectId || (!parentIds.has(item.id) && !item.runIds.length)),
  );
  const movingTask =
    organize === 'task' ? moveOptions.find((item) => item.id === selection) : undefined;
  const begin = (relation: 'goal' | 'task') => {
    setSelection(relation === 'goal' ? project.goalId || '' : '');
    setError('');
    setOrganize(relation);
  };
  const organizeTitle = organize === 'goal' ? t('changeParentGoal') : t('moveAnExistingTask');
  const direct = tasks.filter((item) => !item.parentId);
  const { rows: projectResults } = workResultRows(work, project.id);
  const results: typeof projectResults = [];
  const resultOwners = new Set<string>();
  for (const row of projectResults) {
    if (row.owner && resultOwners.has(row.owner.id)) continue;
    results.push(row);
    if (row.owner) resultOwners.add(row.owner.id);
    if (results.length === 3) break;
  }
  const resourceTasks = tasks
    .filter((item) => item.artifacts.length && !resultOwners.has(item.id))
    .slice(0, 4);
  const goal = work.goalForProject(project.id);
  const statusGroup = filter && workProgressGroups()[filter];
  const completion = workCompletion(direct);
  const current = statusGroup
    ? direct.filter(statusGroup.test)
    : direct
        .filter((item) => item.stage !== 'done' && item.stage !== 'cancelled')
        .sort(
          (a, b) =>
            Number(workNeedsAttention(b, false, allItems)) -
              Number(workNeedsAttention(a, false, allItems)) || b.updatedAt - a.updatedAt,
        )
        .slice(0, 5);
  const rules = project.rules;
  const executor = rules?.executor || project.executor;
  const hasSettings = goal || project.directory || executor || rules?.handoff || rules?.instruction;
  const directoryName =
    project.directory.split(/[\\/]/).filter(Boolean).at(-1) || project.directory;
  return (
    <section
      className={`${base.itemsPanel} ${styles.projectPane}`}
      aria-label={t('projectOverview')}
      data-work-scroll="page"
    >
      <div className={styles.projectOverview}>
        <div className={styles.overviewSections}>
          {!!completion.total && (
            <section aria-label={t('projectProgress')}>
              <WorkOverviewProgress
                progress={completion}
                filter={filter}
                select={selectFilter}
                label={t('directTaskProgress')}
              />
            </section>
          )}
          {(!!current.length || filter) && (
            <section
              className={styles.overviewSection}
              aria-label={
                statusGroup ? t('tasksByStatus', { label: statusGroup.label }) : t('currentWork')
              }
            >
              <header>
                <h2>
                  {statusGroup
                    ? t('tasksByStatus', { label: statusGroup.label })
                    : t('currentWork')}
                </h2>
                {filter ? (
                  <WorkButton compact variant="secondary" onClick={() => selectFilter(undefined)}>
                    {t('clearProgressFilter')}
                  </WorkButton>
                ) : (
                  <WorkButton compact variant="secondary" onClick={showTasks}>
                    {t('viewTask')}
                  </WorkButton>
                )}
              </header>
              {!!current.length && (
                <ul className={styles.overviewRows}>
                  {current.map((item) => (
                    <WorkTaskRow
                      key={item.id}
                      item={item}
                      work={work}
                      sceneId={sceneId}
                      run={rowRuns.get(item.activeRun?.taskId || item.runIds.at(-1) || '')}
                      attention={attentionById.get(item.id)}
                      menu={taskMenu(item)}
                      open={() => work.select(item.id)}
                      reportError={toastError}
                    />
                  ))}
                </ul>
              )}
            </section>
          )}
          {(results.length > 0 || resourceTasks.length > 0) && (
            <section className={styles.overviewSection} aria-label={t('materialsAndResults')}>
              <header>
                <h2>{t('materialsAndResults')}</h2>
                <WorkButton compact variant="secondary" onClick={showResults}>
                  {t('viewResults')}
                </WorkButton>
              </header>
              <ul className={styles.resourceRows}>
                {results.map(
                  ({
                    id,
                    owner,
                    root,
                    taskId,
                    result,
                    title,
                    files,
                    historical,
                    partial,
                    canOpenDelivery,
                  }) => {
                    const summary =
                      !files.length &&
                      result &&
                      markdownText(cleanContent(result.summary).split(/\n\s*\n/, 1)[0]).trim();
                    return (
                      <li key={id} className={styles.overviewResult}>
                        <div>
                          <strong title={owner?.title || title}>
                            {partial && workText('partialFiles') + ' · '}
                            {owner?.title || title}
                          </strong>
                          <div className={styles.resourceActions}>
                            {!!owner?.artifacts.length && (
                              <WorkButton compact onClick={() => work.select(owner.id)}>
                                {t('openSourceTask')}
                              </WorkButton>
                            )}
                            {canOpenDelivery && owner && (
                              <WorkButton
                                compact
                                variant="secondary"
                                onClick={() => work.openDelivery(owner.id, id)}
                              >
                                {t('viewDelivery')}
                              </WorkButton>
                            )}
                            {!canOpenDelivery && root && (
                              <WorkButton
                                compact
                                variant="secondary"
                                onClick={() => showResult(taskId, id)}
                              >
                                {t('viewSource')}
                              </WorkButton>
                            )}
                          </div>
                        </div>
                        {summary && <p>{summary}</p>}
                        {files.slice(0, 2).map((file) => (
                          <LocalFileLink
                            key={file.source || file.path}
                            {...workFileTarget(file, historical)}
                            listCard={{ name: file.name }}
                          />
                        ))}
                      </li>
                    );
                  },
                )}
                {resourceTasks.map((item) => (
                  <li key={item.id} className={styles.overviewResult}>
                    <div>
                      <strong title={item.title}>{item.title}</strong>
                      <WorkButton compact variant="secondary" onClick={() => work.select(item.id)}>
                        {t('openSourceTask')}
                      </WorkButton>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className={styles.projectSettings}>
            {hasSettings ? (
              <details {...work.disclosure('project-settings')}>
                <summary>
                  {t('projectSettings')} <Icon name="chat-chevron-right" width="14" height="14" />
                </summary>
                <div className={styles.settingsBody}>
                  <dl>
                    {goal && (
                      <>
                        <dt>{commonText('goal')}</dt>
                        <dd>
                          <WorkButton
                            compact
                            title={goal.title}
                            onClick={() => work.openGoals(goal.id)}
                          >
                            <span>{goal.title}</span>
                          </WorkButton>
                        </dd>
                      </>
                    )}
                    {project.directory && (
                      <>
                        <dt>{t('folder')}</dt>
                        <dd>
                          <WorkButton
                            compact
                            title={project.directory}
                            onClick={copyDirectory}
                            aria-label={t('copyProjectFolder')}
                          >
                            <span>{directoryName}</span>
                          </WorkButton>
                        </dd>
                      </>
                    )}
                    {executor && (
                      <>
                        <dt>{commonText('executor')}</dt>
                        <dd>
                          <WorkExecutorMark executor={executor} showName />
                        </dd>
                      </>
                    )}
                    {rules?.handoff && (
                      <>
                        <dt>{t('review')}</dt>
                        <dd>
                          <WorkExecutorMark executor={rules.handoff.executor} showName />
                        </dd>
                      </>
                    )}
                  </dl>
                  {rules?.instruction && (
                    <section className={styles.rule}>
                      <h3>{t('projectRules')}</h3>
                      <p>{rules.instruction}</p>
                    </section>
                  )}
                </div>
              </details>
            ) : (
              <h2>{t('projectSettings')}</h2>
            )}
            <WorkIconButton
              icon="more"
              compact
              variant="secondary"
              label={t('projectSettingsActions')}
              aria-haspopup="dialog"
              aria-expanded={settingsOpen}
              popoverTarget={settingsId}
            />
            <WorkPopover
              id={settingsId}
              label={t('projectSettingsActions')}
              className={base.displayMenu}
              width={192}
              align="end"
              initialFocus="button"
              onOpenChange={setSettingsOpen}
              onClick={(event) => {
                if ((event.target as Element).closest('button')) event.currentTarget.hidePopover();
              }}
            >
              <WorkButton icon="settings" aria-haspopup="dialog" onClick={openSettings}>
                {t('projectRunSettings')}
              </WorkButton>
              <WorkButton icon="goal" aria-haspopup="dialog" onClick={() => begin('goal')}>
                {goal ? t('changeGoal') : t('linkGoal')}
              </WorkButton>
              {!project.directory && (
                <WorkButton icon="folder" onClick={attachDirectory}>
                  {t('linkFolder')}
                </WorkButton>
              )}
              <WorkButton icon="move" aria-haspopup="dialog" onClick={() => begin('task')}>
                {t('moveTask')}
              </WorkButton>
            </WorkPopover>
          </div>
        </div>
      </div>
      {organize && (
        <Dialog
          open
          busy={busy}
          onClose={() => setOrganize(undefined)}
          className={`${base.itemDialog} ${base.standardDialog}`}
          aria-labelledby="work-project-organize-title"
        >
          <form
            className={`dialog-form ${base.itemEditor}`}
            onSubmit={async (event) => {
              event.preventDefault();
              if (pending.current) return;
              if (organize === 'task' && !movingTask) return;
              pending.current = true;
              setBusy(true);
              setError('');
              try {
                if (organize === 'goal')
                  await work.linkProject(project.id, selection, project.goalId || '');
                else if (movingTask)
                  await work.items.updateTaskFields(movingTask, { projectId: project.id });
                setOrganize(undefined);
              } catch (reason) {
                setError((reason as Error).message);
              } finally {
                pending.current = false;
                setBusy(false);
              }
            }}
          >
            <header className="dialog-heading">
              <h2 id="work-project-organize-title">{organizeTitle}</h2>
            </header>
            <div className={`dialog-body ${base.itemEditorBody}`}>
              <p>
                {organize === 'goal'
                  ? t('goalLinkHint')
                  : t('moveTaskHint', { name: project.name })}
              </p>
              <WorkRelationSelect
                candidates={
                  organize === 'goal' ? goalOptions : workRelationTaskOptions(work, moveOptions)
                }
                kind={organize === 'goal' ? commonText('goal') : commonText('task')}
                value={selection}
                change={setSelection}
                disabled={busy}
              />
              {movingTask && (
                <TaskAssignmentDirectory
                  item={movingTask}
                  hasSubtasks={parentIds.has(movingTask.id)}
                />
              )}
              {organize === 'goal' && selection && (
                <WorkButton disabled={busy} onClick={() => setSelection('')}>
                  {t('clearGoal')}
                </WorkButton>
              )}
              {error && (
                <p className={base.itemError} role="alert">
                  {error}
                </p>
              )}
            </div>
            <footer className="dialog-footer">
              <div className={base.itemActions}>
                <WorkButton
                  variant="secondary"
                  disabled={busy}
                  onClick={() => setOrganize(undefined)}
                >
                  {commonText('cancel')}
                </WorkButton>
                <WorkButton
                  type="submit"
                  variant="primary"
                  icon={organize === 'goal' ? 'edit' : 'move'}
                  pending={busy}
                  disabled={
                    organize === 'goal' ? selection === (project.goalId || '') : !movingTask
                  }
                >
                  {organize === 'goal'
                    ? selection
                      ? t('saveAssignment')
                      : t('removeAssignment')
                    : t('confirmMove')}
                </WorkButton>
              </div>
            </footer>
          </form>
        </Dialog>
      )}
    </section>
  );
}

type WorkProgressFilter = 'done' | 'remaining' | 'cancelled';

const workProgressGroups = localized(
  () =>
    ({
      done: {
        label: commonText('completed'),
        stage: 'done',
        test: (item: WorkItem) => item.stage === 'done',
      },
      remaining: {
        label: t('incomplete'),
        stage: 'todo',
        test: (item: WorkItem) => item.stage !== 'done' && item.stage !== 'cancelled',
      },
      cancelled: {
        label: t('cancelled'),
        stage: 'cancelled',
        test: (item: WorkItem) => item.stage === 'cancelled',
      },
    }) as const,
);

function WorkOverviewProgress({
  progress,
  filter,
  select,
  label,
}: {
  progress: WorkCompletion;
  filter?: WorkProgressFilter;
  select: (filter?: WorkProgressFilter) => void;
  label: string;
}) {
  return (
    <div className={styles.progress} role="group" aria-label={label}>
      <header>
        <h2>{t('taskProgress')}</h2>
        <small title={progress.label}>
          {progress.denominator > 0
            ? t('completedCount', {
                completed: progress.completed,
                denominator: progress.denominator,
              })
            : progress.total
              ? t('noTasksToCount')
              : t('noTasksYet')}
        </small>
      </header>
      {progress.denominator > 0 && (
        <progress
          aria-label={t('completedTasks')}
          title={progress.label}
          value={progress.completed}
          max={progress.denominator}
        />
      )}
      {progress.total > 0 && (
        <div className={styles.progressActions}>
          {(Object.keys(workProgressGroups()) as WorkProgressFilter[]).map((key) => {
            const { label, stage } = workProgressGroups()[key];
            const count =
              key === 'done'
                ? progress.completed
                : key === 'remaining'
                  ? progress.remaining
                  : progress.cancelled;
            return (
              count > 0 && (
                <WorkButton
                  key={key}
                  compact
                  variant="secondary"
                  aria-pressed={filter === key}
                  aria-label={t('viewStatusTasks', { label, count })}
                  onClick={() => select(filter === key ? undefined : key)}
                >
                  <WorkStageMark stage={stage} />
                  {label} <strong>{count}</strong>
                </WorkButton>
              )
            );
          })}
        </div>
      )}
    </div>
  );
}

type WorkRelationCandidate = {
  id: string;
  title: string;
  context?: string;
  disabled?: boolean;
};

function workRelationTaskOptions(work: WorkModel, tasks: WorkItem[]): WorkRelationCandidate[] {
  const projects = new Map(work.projects.map((project) => [project.id, project.name]));
  const parents = new Map(work.snapshot?.items?.map((task) => [task.id, task.title]));
  return tasks.map((task) => ({
    id: task.id,
    title: task.title,
    context: [
      commonText('task'),
      projects.get(task.projectId) || t('unassigned'),
      parents.get(task.parentId),
    ]
      .filter(Boolean)
      .join(' · '),
  }));
}

function WorkRelationSelect({
  candidates,
  kind,
  value,
  change,
  disabled,
}: {
  candidates: WorkRelationCandidate[];
  kind: string;
  value: string;
  change: (value: string) => void;
  disabled?: boolean;
}) {
  const [search, setSearch] = useState('');
  const needle = search.trim().toLocaleLowerCase();
  const shown = candidates.filter(
    (option) =>
      option.id === value ||
      [option.title, option.context, option.id].some((text) =>
        text?.toLocaleLowerCase().includes(needle),
      ),
  );
  return (
    <div className={styles.relationChoice}>
      <WorkSearchField
        clear={search && !disabled ? () => setSearch('') : undefined}
        clearLabel={t('clearKindSearch', { kind })}
      >
        <input
          type="search"
          aria-label={t('searchKind', { kind })}
          placeholder={t('searchKind', { kind })}
          value={search}
          disabled={disabled}
          onChange={(event) => setSearch(event.target.value)}
        />
      </WorkSearchField>
      <select
        aria-label={t('chooseKind', { kind })}
        value={value}
        disabled={disabled}
        onChange={(event) => change(event.target.value)}
      >
        <option value="">
          {shown.length ? t('chooseKind', { kind }) : t('noMatchesForKind', { kind })}
        </option>
        {shown.map((option) => {
          const duplicate = candidates.some(
            (row) => row.id !== option.id && row.title === option.title,
          );
          return (
            <option key={option.id} value={option.id} disabled={option.disabled}>
              {option.title}
              {option.context && ' · ' + option.context}
              {duplicate && ' · ' + option.id.slice(-6)}
            </option>
          );
        })}
      </select>
    </div>
  );
}
