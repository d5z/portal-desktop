import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { listSeparator } from '../../../shared/i18n';
import { EmptyResults } from '../../shared/components/empty-results';
import { useState } from 'react';
import { workProjectProgress, type WorkItem } from '../../../shared/work/domain';
import { WorkButton, WorkIconButton } from '../components/controls';
import { WorkProjectProperties } from '../components/object-properties';
import { WorkProjectMaterials } from '../components/artifacts';
import { WorkTaskGroups } from './task-board';
import { WorkTaskToolbar, WorkTaskViewEditor } from './task-toolbar';
import {
  combineTaskFilters,
  orderTaskView,
  taskFilterOptions,
  taskGroups,
  taskStageVisible,
  taskViewPresentation,
} from '../models/task-view';
import { WorkProgress } from '../components/progress';
import type { WorkTaskViewProps } from './types';
import styles from '../work.module.scss';

export function WorkTaskCollection({
  work,
  sceneId,
  scopedTasks,
  matchingTasks,
  peek,
  toolbarHost,
  busy,
  taskMenuProps,
  rowRuns,
  attentionById,
  openFromList,
  openItem,
  openArtifact,
  copyDirectory,
  attachProjectDirectory,
  inspector,
  created,
  dismissCreated,
  reportError,
}: WorkTaskViewProps & {
  openFromList: (item: WorkItem, groupId?: string, opener?: HTMLButtonElement) => void;
  openItem: (item: WorkItem) => void;
  created?: WorkItem;
  dismissCreated: () => void;
  busy: boolean;
  scopedTasks: WorkItem[];
  matchingTasks: WorkItem[];
  toolbarHost: HTMLDivElement | null;
  peek: boolean;
  inspector?: { open: boolean; toggle: () => void };
}) {
  const items = work.snapshot?.items || [];
  const project = work.views.scopeId;
  const [selecting, setSelecting] = useState(false);
  const currentProject = work.projects.find((row) => row.id === project);
  const showInspector = inspector?.open && !peek;
  const { search, filters, display } = work.views.current;
  const saved = work.views.savedSettings;
  const filtered = Object.keys(filters).length > 0 || !!Object.keys(saved?.filters ?? {}).length;
  const filtering = !!search.trim() || !!saved?.search || filtered;
  const groupFilters =
    combineTaskFilters(saved?.filters ?? {}, filters) ?? saved?.filters ?? filters;
  const rows = orderTaskView(
    matchingTasks.filter(
      (row) =>
        !row.id.startsWith('work_') ||
        taskStageVisible(row.stage, display, filters, saved?.filters),
    ),
    display.sort,
    display.direction,
  );
  const allHidden = !rows.length && matchingTasks.length > 0;
  const hiddenDone = allHidden ? matchingTasks.filter((row) => row.stage === 'done').length : 0;
  const hiddenCancelled = allHidden ? matchingTasks.length - hiddenDone : 0;
  const { grouping, showEmptyGroups } = taskViewPresentation(display, project, filtering);
  const filterOptions = taskFilterOptions(scopedTasks, work.projects, project, work.goals);

  const groups = taskGroups(
    rows,
    grouping,
    work.projects,
    filterOptions,
    project,
    groupFilters,
    display,
  );
  const hasVisibleGroups = showEmptyGroups && grouping !== 'none' && groups.length > 0;

  return (
    <>
      <div
        className={styles.taskCollection}
        data-work-scroll="page"
        data-selecting={selecting || undefined}
        data-work-under-peek={peek || undefined}
        data-project-page={
          (!!currentProject && !work.views.draft && !work.views.active) || undefined
        }
      >
        <WorkTaskViewEditor work={work} />
        <WorkTaskToolbar work={work} options={filterOptions} host={toolbarHost} />
        {created && (
          <div className={styles.itemReceipt} role="status">
            <span title={created.title}>{t('createdTitle', { title: created.title })}</span>
            <WorkButton
              compact
              onClick={() => {
                openItem(created);
                dismissCreated();
              }}
            >
              {t('viewTask')}
            </WorkButton>
            <WorkIconButton
              icon="close"
              compact
              label={t('dismissCreationMessage')}
              onClick={dismissCreated}
            />
          </div>
        )}
        {allHidden ? (
          <div className={styles.hiddenTasks}>
            <span role="status">
              {t('hiddenTasks', {
                value: [
                  hiddenDone && t('hiddenCompleted', { hiddenDone }),
                  hiddenCancelled && t('hiddenCancelled', { hiddenCancelled }),
                ]
                  .filter(Boolean)
                  .join(listSeparator),
              })}
            </span>
            <WorkButton
              variant="secondary"
              onClick={() => {
                if (grouping === 'stage') {
                  if (hiddenDone) work.views.setGroupOpen(grouping, 'done', true);
                  if (hiddenCancelled) work.views.setGroupOpen(grouping, 'cancelled', true);
                }
                work.views.setDisplay({
                  showDone: !!hiddenDone || display.showDone,
                  showCancelled: !!hiddenCancelled || display.showCancelled,
                });
              }}
            >
              {t('showTasks')}
            </WorkButton>
          </div>
        ) : rows.length || hasVisibleGroups ? (
          <WorkTaskGroups
            sceneId={sceneId}
            work={work}
            groups={groups}
            grouping={grouping}
            display={display}
            collection
            busy={busy}
            showEmptyGroups={showEmptyGroups}
            filtering={filtering}
            projectContext={!!project}
            open={openFromList}
            menu={(row, actions = []) =>
              taskMenuProps(
                row,
                !selecting && !work.views.draft && row.id.startsWith('work_')
                  ? [
                      ...actions,
                      { label: t('selectTasks'), icon: 'check', run: () => setSelecting(true) },
                    ]
                  : actions,
              )
            }
            selecting={selecting}
            exitSelection={() => setSelecting(false)}
            reportError={reportError}
            rowRuns={rowRuns}
            attentionById={attentionById}
          />
        ) : filtering ? (
          <EmptyResults
            quiet
            compact
            title={t('noMatchingTasks')}
            action={
              !filtered && search.trim()
                ? {
                    label: commonText('clearSearch'),
                    onClick: () => work.views.update({ search: '' }),
                  }
                : undefined
            }
          />
        ) : (
          <EmptyResults quiet title={t('noTasksYet')} />
        )}
        {currentProject && !work.views.draft && !work.views.active && (
          <WorkProjectMaterials
            key={'materials:' + currentProject.id}
            project={currentProject}
            items={items.filter((row) => row.projectId === currentProject.id)}
            work={work}
            openLink={openArtifact}
            openTask={(owner, opener) => openFromList(owner, undefined, opener)}
            directory={currentProject.directory}
          />
        )}
      </div>
      {showInspector && currentProject && (
        <aside
          className={styles.projectInspector}
          aria-label={t('projectInspector')}
          data-work-scroll="inspector"
        >
          <header>
            <h2>{t('propertiesAndProgress')}</h2>
            <WorkIconButton
              icon="close"
              compact
              label={t('closeProjectInspector')}
              onClick={inspector?.toggle}
            />
          </header>
          <WorkProjectProperties project={currentProject} work={work} facts />
          <WorkProgress
            completion={workProjectProgress(items, project)}
            scope="project"
            size={20}
          />
          <dl className={styles.projectDirectory}>
            <dt>{t('projectFolder')}</dt>
            <dd>
              {currentProject.directory ? (
                <button
                  type="button"
                  title={currentProject.directory}
                  onClick={() => copyDirectory(currentProject.directory)}
                >
                  {currentProject.directory}
                </button>
              ) : (
                <button type="button" onClick={() => attachProjectDirectory(currentProject.id)}>
                  {t('linkFolder')}
                </button>
              )}
            </dd>
          </dl>
        </aside>
      )}
    </>
  );
}
