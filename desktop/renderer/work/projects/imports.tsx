import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { localeTag } from '../../../shared/i18n';
import { EmptyResults } from '../../shared/components/empty-results';
import { useMemo, useState } from 'react';
import type { WorkModel } from '../models/work';
import type { WorkImportCatalog } from '../../../shared/work/types';
import { workDirectoryKey } from '../../../shared/work/domain';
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
  // Reapply only the user's edits if a refresh finds new sessions or updated selections.
  const [changes, setChanges] = useState(new Map<string, boolean>());
  const { projectIds, taskIds } = useMemo(() => {
    const projectIds = new Set(catalog.projectIds);
    const taskIds = new Set(catalog.taskIds);
    for (const { id } of [...catalog.projects, ...catalog.tasks]) {
      const selected = changes.get(id);
      if (selected === undefined) continue;
      const ids = id.startsWith('agent_') ? taskIds : projectIds;
      if (selected) ids.add(id);
      else ids.delete(id);
    }
    return { projectIds, taskIds };
  }, [catalog, changes]);
  const [source, setSource] = useState('all');
  const [expanded, setExpanded] = useState<Record<string, number>>({});
  const unassignedName = t('unassigned');
  const rows = useMemo(() => {
    const tasksByProject = new Map<string, typeof catalog.tasks>();
    const projects = new Map(catalog.projects.map((project) => [project.id, project]));
    const directories = new Map(
      catalog.projects.map((project) => [project.executor + ':' + project.directory, project]),
    );
    for (const task of catalog.tasks) {
      const project = task.projectId
        ? projects.get(task.projectId)
        : directories.get(task.executor + ':' + task.workdir);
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
      .map((project) => ({ ...project, tasks: tasksByProject.get(project.id) || [] }))
      .filter((project) => project.directory || project.tasks.length);
  }, [catalog, unassignedName]);
  const groups = useMemo(() => {
    const search = query.toLowerCase().trim();
    const byDirectory = new Map<string, (typeof rows)[number] & { ids: string[] }>();
    for (const row of rows) {
      if (source !== 'all' && row.executor !== source) continue;
      const match = `${row.name} ${row.directory}`.toLowerCase().includes(search);
      const tasks = match
        ? row.tasks
        : row.tasks.filter((task) => task.brief?.toLowerCase().includes(search));
      if (!match && !tasks.length) continue;
      // Keep source-specific IDs for saving, even when Work shows a single directory.
      const key = row.directory ? workDirectoryKey(row.directory) : row.id;
      const group = byDirectory.get(key);
      if (group) {
        group.ids.push(row.id);
        group.tasks.push(...tasks);
      } else {
        byDirectory.set(key, { ...row, ids: row.directory ? [row.id] : [], tasks: [...tasks] });
      }
    }
    return [...byDirectory.values()];
  }, [rows, query, source]);
  const agentName = (id?: string) => catalog.agents.find((agent) => agent.id === id)?.name || id;
  const visibleTasks = groups.flatMap((group) => group.tasks);
  const visibleProjects = groups.filter((group) => group.directory);
  const visibleIds = visibleProjects.flatMap((group) => group.ids);
  const directories = (projects: Set<string>, sessions?: Set<string>) =>
    new Set(
      rows
        .filter(
          (row) =>
            row.directory &&
            (projects.has(row.id) || row.tasks.some((task) => sessions?.has(task.id))),
        )
        .map((row) => workDirectoryKey(row.directory)),
    );
  const selectedDirectories = directories(projectIds, taskIds);
  const selectedCount = catalog.tasks.filter((task) => taskIds.has(task.id)).length;
  const removedProjects = [...directories(new Set(catalog.projectIds))].filter(
    (key) => !selectedDirectories.has(key),
  ).length;
  const removedTasks = catalog.taskIds.filter((id) => !taskIds.has(id)).length;
  const removing = removedProjects > 0 || removedTasks > 0;
  const change = (projects: string[], tasks: string[], checked: boolean) => {
    setChanges((previous) => {
      const next = new Map(previous);
      for (const id of [...projects, ...tasks]) next.set(id, checked);
      return next;
    });
  };
  const allSelected = [
    ...visibleProjects.map(
      (group) =>
        group.ids.some((id) => projectIds.has(id)) ||
        group.tasks.some((task) => taskIds.has(task.id)),
    ),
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
          <small role="status">
            {t('importCounts', { projects: visibleProjects.length, sessions: visibleTasks.length })}
          </small>
          <WorkButton
            variant="secondary"
            icon="refresh"
            disabled={work.importSaving}
            pending={work.importLoading}
            onClick={() => void work.openImports()}
          >
            {t('refreshList')}
          </WorkButton>
        </div>
        <div className={styles.importGroups}>
          {catalog.agents
            .filter(
              (agent) =>
                !agent.available &&
                !agent.historyAvailable &&
                (source === 'all' || source === agent.id),
            )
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
                    visibleIds,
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
                  visibleIds.filter((id) => !catalog.projectIds.includes(id)),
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
              />
            ))}
          {groups.map((group) => {
            const selected = group.tasks.filter((task) => taskIds.has(task.id)).length;
            const checked =
              (selected > 0 || group.ids.every((id) => projectIds.has(id))) &&
              selected === group.tasks.length;
            const shared = group.ids.length > 1;
            return (
              <section
                key={group.id}
                className={styles.importGroup}
                aria-label={shared ? group.name : `${group.executor} ${group.name}`}
              >
                <label className={styles.importProject}>
                  <input
                    type="checkbox"
                    checked={checked}
                    ref={(el) => {
                      if (el)
                        el.indeterminate =
                          !checked && (selected > 0 || group.ids.some((id) => projectIds.has(id)));
                    }}
                    onChange={(event) =>
                      change(
                        group.ids,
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
                    {!shared && <>{agentName(group.executor)} · </>}
                    {selected}/{group.tasks.length}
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
                    {shared && <small>{agentName(task.executor)}</small>}
                    {task.historyOnly && (
                      <small>
                        {task.historySummary ? t('localHistorySummary') : t('localHistoryReadOnly')}
                      </small>
                    )}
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
                length: selectedDirectories.size,
                selectedCount,
              })}
        </span>
        <WorkButton
          variant="primary"
          icon="download"
          disabled={work.importLoading}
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
