import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { localeTag } from '../../../shared/i18n';
import { EmptyResults } from '../../shared/components/empty-results';
import { useMemo, useState } from 'react';
import type { WorkModel } from '../models/work';
import type { WorkImportCatalog } from '../../../shared/work/types';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkButton } from '../components/controls';
import styles from '../work.module.scss';

export function WorkImports({
  work,
  catalog,
  query,
  clearQuery,
  onSynced,
}: {
  work: WorkModel;
  catalog: WorkImportCatalog;
  query: string;
  clearQuery: () => void;
  onSynced: (message: string) => void;
}) {
  const [projectIds, setProjectIds] = useState(() => new Set(catalog.projectIds));
  const [taskIds, setTaskIds] = useState(() => new Set(catalog.taskIds));
  const [source, setSource] = useState('all');
  const [expanded, setExpanded] = useState<Record<string, number>>({});
  const unassignedName = t('unassigned');
  const groups = useMemo(() => {
    const search = query.toLowerCase().trim();
    const tasksByProject = new Map<string, typeof catalog.tasks>();
    for (const task of catalog.tasks) {
      const project = catalog.projects.find(
        (project) =>
          project.id === task.projectId ||
          (!task.projectId &&
            project.executor === task.executor &&
            project.directory === task.workdir),
      );
      const key = project?.id || `${task.executor}_unassigned`;
      const tasks = tasksByProject.get(key) || [];
      tasks.push(task);
      tasksByProject.set(key, tasks);
    }
    return [
      ...catalog.projects,
      ...catalog.agents.map((agent) => ({
        id: `${agent.id}_unassigned`,
        name: unassignedName,
        directory: '',
        executor: agent.id,
      })),
    ]
      .filter((project) => source === 'all' || project.executor === source)
      .map((project) => ({ ...project, tasks: tasksByProject.get(project.id) || [] }))
      .filter((project) => project.directory || project.tasks.length)
      .map((project) => ({
        ...project,
        tasks: `${project.name} ${project.directory}`.toLowerCase().includes(search)
          ? project.tasks
          : project.tasks.filter((task) => (task.brief || '').toLowerCase().includes(search)),
      }))
      .filter(
        (project) =>
          !search ||
          project.tasks.length ||
          `${project.name} ${project.directory}`.toLowerCase().includes(search),
      );
  }, [catalog, query, source, unassignedName]);
  const visibleTasks = groups.flatMap((group) => group.tasks);
  const visibleProjects = groups.filter((group) => group.directory);
  const selectedCount = catalog.tasks.filter((task) => taskIds.has(task.id)).length;
  const removedProjects = catalog.projectIds.filter((id) => !projectIds.has(id)).length;
  const removedTasks = catalog.taskIds.filter((id) => !taskIds.has(id)).length;
  const removing = removedProjects > 0 || removedTasks > 0;
  const change = (projects: string[], tasks: string[], checked: boolean) => {
    setProjectIds((previous) => {
      const next = new Set(previous);
      for (const id of projects) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
    setTaskIds((previous) => {
      const next = new Set(previous);
      for (const id of tasks) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };
  const allSelected = [
    ...visibleProjects.map((project) => projectIds.has(project.id)),
    ...visibleTasks.map((task) => taskIds.has(task.id)),
  ];
  return (
    <section
      data-work-scroll="page"
      className={styles.importPanel}
      aria-label={t('importSelectionTitle')}
    >
      <div className={styles.importContent}>
        <header className={styles.importHeading}>
          <h2>{t('importProjectsAndSessions')}</h2>
          <WorkButton
            variant="secondary"
            disabled={work.importSaving}
            onClick={() => {
              work.importing = false;
              work.changed();
            }}
          >
            {commonText('cancel')}
          </WorkButton>
        </header>
        <p className={styles.importHelp}>{t('importHint')}</p>
        <div className={styles.importToolbar}>
          <select
            aria-label={t('importSource')}
            value={source}
            onChange={(event) => setSource(event.target.value)}
          >
            <option value="all">{t('allSources')}</option>
            {catalog.agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.name}
              </option>
            ))}
          </select>
        </div>
        <div className={styles.importGroups}>
          {catalog.agents
            .filter((agent) => !agent.available)
            .map((agent) => (
              <div key={agent.id} className={styles.importNotice}>
                <strong>{agent.name}</strong>
                <span>{agent.message || t('connectionRequired')}</span>
                {agent.capabilities?.connect && (
                  <button onClick={() => void work.connectAgent(agent.id)}>
                    {t('connectName', { name: agent.name })}
                  </button>
                )}
              </div>
            ))}
          {work.connectionNotice && (
            <p className={styles.hint} role="status">
              {work.connectionNotice}
            </p>
          )}
          {work.importError && (
            <p className={styles.error} role="alert">
              {work.importError}
            </p>
          )}
          <div className={styles.importSelectAll}>
            <label>
              <input
                type="checkbox"
                aria-label={
                  query || source !== 'all'
                    ? t('selectAllResults')
                    : t('selectAllProjectsAndSessions')
                }
                checked={allSelected.length > 0 && allSelected.every(Boolean)}
                ref={(el) => {
                  if (el)
                    el.indeterminate = allSelected.some(Boolean) && !allSelected.every(Boolean);
                }}
                onChange={(event) =>
                  change(
                    visibleProjects.map((project) => project.id),
                    visibleTasks.map((task) => task.id),
                    event.target.checked,
                  )
                }
              />
              {query || source !== 'all'
                ? t('selectAllResults')
                : t('selectAllProjectsAndSessions')}
            </label>
            <button
              onClick={() =>
                change(
                  visibleProjects
                    .filter((project) => !catalog.projectIds.includes(project.id))
                    .map((project) => project.id),
                  visibleTasks
                    .filter((task) => !catalog.taskIds.includes(task.id))
                    .map((task) => task.id),
                  false,
                )
              }
            >
              {t('clearNewSelections')}
            </button>
          </div>
          {!groups.length &&
            !work.importLoading &&
            !work.importError &&
            (query.trim() || source !== 'all' ? (
              <EmptyResults
                icon={<WorkIcon name="search" width="24" height="24" />}
                title={t('noMatchingProjectsOrSessions')}
                description={t('noImportsHint')}
                action={{
                  label: commonText('clearFilters'),
                  onClick: () => {
                    clearQuery();
                    setSource('all');
                  },
                }}
              />
            ) : (
              <EmptyResults
                icon={<WorkIcon name="download" width="24" height="24" />}
                title={t('nothingToImport')}
                description={t('importRefreshHint')}
                action={{ label: t('refreshList'), onClick: () => void work.openImports() }}
              />
            ))}
          {groups.map((group) => {
            const selected = group.tasks.filter((task) => taskIds.has(task.id)).length;
            const checked =
              (!group.directory || projectIds.has(group.id)) && selected === group.tasks.length;
            return (
              <section
                key={group.id}
                className={styles.importGroup}
                aria-label={`${group.executor} ${group.name}`}
              >
                <label className={styles.importProject}>
                  <input
                    type="checkbox"
                    checked={checked}
                    ref={(el) => {
                      if (el)
                        el.indeterminate = !checked && (selected > 0 || projectIds.has(group.id));
                    }}
                    onChange={(event) =>
                      change(
                        group.directory ? [group.id] : [],
                        group.tasks.map((task) => task.id),
                        event.target.checked,
                      )
                    }
                  />
                  <WorkIcon name={group.directory ? 'project' : 'session'} width="16" height="16" />
                  <span>
                    <strong>{group.name}</strong>
                    <small>{group.directory || group.executor}</small>
                  </span>
                  <span>
                    {catalog.agents.find((agent) => agent.id === group.executor)?.name ||
                      group.executor}{' '}
                    · {selected}/{group.tasks.length}
                  </span>
                </label>
                {group.tasks.slice(0, expanded[group.id] || 60).map((task) => (
                  <label key={task.id} className={styles.importTask}>
                    <input
                      type="checkbox"
                      checked={taskIds.has(task.id)}
                      onChange={(event) => change([], [task.id], event.target.checked)}
                    />
                    <span title={task.brief}>{task.brief || t('untitledSession')}</span>
                    <time>
                      {new Date(task.createdAt).toLocaleDateString(localeTag, {
                        month: 'numeric',
                        day: 'numeric',
                      })}
                    </time>
                  </label>
                ))}
                {group.tasks.length > (expanded[group.id] || 60) && (
                  <button
                    className={styles.showMore}
                    onClick={() =>
                      setExpanded((current) => ({
                        ...current,
                        [group.id]: (current[group.id] || 60) + 60,
                      }))
                    }
                  >
                    {t('moreSessions', { value: group.tasks.length - (expanded[group.id] || 60) })}
                  </button>
                )}
                {!group.tasks.length && (
                  <p className={styles.projectEmpty}>{t('noSessionsInThisProject')}</p>
                )}
              </section>
            );
          })}
        </div>
      </div>
      <footer className={styles.importFooter}>
        <span aria-live="polite">
          {removing
            ? t('removeSelection', { removedProjects, removedTasks })
            : t('importSelection', {
                length: catalog.projects.filter((project) => projectIds.has(project.id)).length,
                selectedCount,
              })}
        </span>
        <WorkButton
          variant="primary"
          icon="download"
          pending={work.importSaving}
          onClick={async () => {
            const message = await work.saveImports({
              projectIds: [...projectIds],
              taskIds: [...taskIds],
            });
            if (message) onSynced(message);
          }}
        >
          {removing ? t('syncAndRemove') : t('syncSelected')}
        </WorkButton>
      </footer>
    </section>
  );
}
