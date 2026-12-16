import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { localized, localeTag } from '../../../shared/i18n';
import { EmptyResults } from '../../shared/components/empty-results';
import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import type { WorkProject } from '../../../shared/work/types';
import { workStages, type WorkItem } from '../../../shared/work/domain';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import { WorkButton, WorkIconButton } from '../components/controls';
import { WorkFieldPicker } from '../components/picker';
import { WorkStageMark } from '../tasks/stage-mark';
import styles from '../work.module.scss';

type MenuProps = Pick<
  ComponentProps<'button'>,
  'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'
>;
type ProjectWithItems = WorkProject & { items: WorkItem[] };
type SearchHit = { item: WorkItem; path: string };
const projectSortOptions = localized(
  () =>
    [
      { value: 'manual', label: t('manualSorting') },
      { value: 'name', label: t('byName') },
      { value: 'created', label: t('recentlyCreated') },
    ] as const,
);
type ProjectSort = ReturnType<typeof projectSortOptions>[number]['value'];
type ProjectNavigation = { sort: ProjectSort; order: string[] };
const projectNamesOrder = localized(
  () => new Intl.Collator(localeTag, { numeric: true, sensitivity: 'base' }),
);

function readProjectNavigation(key: string): ProjectNavigation {
  try {
    const saved = JSON.parse(
      localStorage.getItem(key) || 'null',
    ) as Partial<ProjectNavigation> | null;
    const sort =
      projectSortOptions().find((option) => option.value === saved?.sort)?.value ?? 'manual';
    return {
      sort,
      order: Array.isArray(saved?.order) ? saved.order.filter((id) => typeof id === 'string') : [],
    };
  } catch {
    return { sort: 'manual', order: [] };
  }
}

export type WorkSidebarSearchEntry = {
  id: string;
  title: string;
  description?: string;
  terms?: string[];
  icon: WorkIconName;
  open: () => void;
  menu?: MenuProps;
};
export type WorkSidebarSearchGroup = { label: string; rows: WorkSidebarSearchEntry[] };

export function WorkProjectList({
  endpoint,
  projects,
  activeProjectId,
  openProjectMenu,
  visible,
  query,
  items,
  searchGroups,
  searchAction,
  historyStatus,
  add,
  selectTask,
  selectProject,
  projectMenu,
  taskMenu,
  reportError,
}: {
  endpoint: string;
  projects: ProjectWithItems[];
  activeProjectId: string;
  openProjectMenu?: string;
  visible: boolean;
  query: string;
  items: readonly WorkItem[];
  searchGroups: WorkSidebarSearchGroup[];
  searchAction?: { label: string; run: () => void };
  historyStatus?: string;
  add: () => void;
  selectTask: (item: WorkItem) => void;
  selectProject: (id: string) => void;
  projectMenu: (project: WorkProject) => MenuProps;
  taskMenu: (task: WorkItem) => MenuProps;
  reportError: (error: unknown) => void;
}) {
  const treeRef = useRef<HTMLElement>(null);
  const selectionRef = useRef<HTMLButtonElement>(null);
  const needle = query.trim().toLowerCase();
  const preferencesKey = 'beings:work-project-navigation:' + endpoint;
  const [navigation, setNavigation] = useState(() => readProjectNavigation(preferencesKey));
  const draggedProject = useRef<string | undefined>(undefined);
  const [drop, setDrop] = useState<{ id: string; edge: 'before' | 'after' }>();
  const saveNavigation = (next: ProjectNavigation) => {
    localStorage.setItem(preferencesKey, JSON.stringify(next));
    setNavigation(next);
  };
  const order = projectNamesOrder();
  const sortedProjects = useMemo(() => {
    const ranks = new Map(navigation.order.map((id, index) => [id, index]));
    return [...projects].sort((a, b) => {
      if (a.id === 'unassigned' || b.id === 'unassigned')
        return Number(b.id === 'unassigned') - Number(a.id === 'unassigned');
      if (navigation.sort === 'name') return order.compare(a.name, b.name);
      if (navigation.sort === 'created') return b.createdAt - a.createdAt;
      return (
        (ranks.get(a.id) ?? navigation.order.length) - (ranks.get(b.id) ?? navigation.order.length)
      );
    });
  }, [navigation, projects, order]);
  const canSort = projects.filter((project) => project.id !== 'unassigned').length > 1;
  const clearDrag = () => {
    draggedProject.current = undefined;
    setDrop(undefined);
  };
  useLayoutEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      const list = treeRef.current;
      const button = selectionRef.current;
      if (!list || !button) return;
      const row = button.getBoundingClientRect();
      const viewport = list.getBoundingClientRect();
      if (row.top < viewport.top) list.scrollTop += row.top - viewport.top;
      else if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom;
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, activeProjectId, needle]);

  const matches = useMemo(() => {
    if (!needle) return undefined;
    const matchingProjects: ProjectWithItems[] = [];
    const tasks: SearchHit[] = [];
    const projectNames = new Map(projects.map((project) => [project.id, project.name]));
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const project of sortedProjects) {
      if (project.name.toLowerCase().includes(needle)) matchingProjects.push(project);
    }
    for (const item of items) {
      const titleMatches = item.title.toLowerCase().includes(needle);
      const branch = item.workspace?.branch;
      if (
        !titleMatches &&
        !branch?.toLowerCase().includes(needle) &&
        ![item.description, ...item.labels].some((value) => value.toLowerCase().includes(needle))
      )
        continue;
      const path: string[] = [];
      for (let parent = byId.get(item.parentId); parent; parent = byId.get(parent.parentId))
        path.push(parent.title);
      path.push(projectNames.get(item.projectId || 'unassigned') ?? t('projectNotSynced'));
      path.reverse();
      if (!titleMatches && branch) path.push(branch);
      tasks.push({ item, path: path.join(' › ') });
    }
    return { projects: matchingProjects, tasks };
  }, [needle, projects, sortedProjects, items]);
  const otherMatches = needle
    ? searchGroups
        .map(({ label, rows }) => ({
          label,
          rows: rows.filter((row) =>
            [row.title, row.description, ...(row.terms || [])].some((value) =>
              value?.toLowerCase().includes(needle),
            ),
          ),
        }))
        .filter((group) => group.rows.length > 0)
    : [];

  const taskButton = (item: WorkItem, path: string) => {
    const description = t('taskLocationDescription', { stage: workStages[item.stage], path });
    return (
      <button
        type="button"
        className={styles.projectTaskButton}
        data-work-tree-item={item.id}
        aria-label={item.title}
        aria-description={description}
        title={item.title + '\n' + path}
        {...taskMenu(item)}
        onClick={() => selectTask(item)}
      >
        <WorkStageMark stage={item.stage} />
        <span>
          <span>{item.title}</span>
          <small>{path}</small>
        </span>
      </button>
    );
  };
  const projectRow = (project: WorkProject) => {
    const selected = project.id === activeProjectId;
    const menu = projectMenu(project);
    const reorderable =
      canSort && !needle && navigation.sort === 'manual' && project.id !== 'unassigned';
    return (
      <div
        key={project.id}
        className={styles.sidebarRow}
        data-sidebar-drop={drop?.id === project.id ? drop.edge : undefined}
        onDragOver={
          reorderable
            ? (event) => {
                if (!draggedProject.current || draggedProject.current === project.id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                const { top, height } = event.currentTarget.getBoundingClientRect();
                const edge = event.clientY > top + height / 2 ? 'after' : 'before';
                if (drop?.id !== project.id || drop.edge !== edge)
                  setDrop({ id: project.id, edge });
              }
            : undefined
        }
        onDragLeave={
          reorderable
            ? (event) => {
                if (
                  !(event.relatedTarget instanceof Node) ||
                  !event.currentTarget.contains(event.relatedTarget)
                ) {
                  setDrop((current) => (current?.id === project.id ? undefined : current));
                }
              }
            : undefined
        }
        onDrop={
          reorderable
            ? (event) => {
                const source = draggedProject.current;
                if (!source || source === project.id) return;
                event.preventDefault();
                const { top, height } = event.currentTarget.getBoundingClientRect();
                const order = sortedProjects
                  .map((row) => row.id)
                  .filter((id) => id !== 'unassigned' && id !== source);
                order.splice(
                  order.indexOf(project.id) + Number(event.clientY > top + height / 2),
                  0,
                  source,
                );
                try {
                  saveNavigation({ sort: 'manual', order });
                } catch (error) {
                  reportError(error);
                } finally {
                  clearDrag();
                }
              }
            : undefined
        }
      >
        <button
          type="button"
          className={styles.sidebarItem}
          data-work-tree-project={project.id}
          aria-label={project.name}
          title={project.name}
          aria-current={selected ? 'page' : undefined}
          draggable={reorderable || undefined}
          onDragStart={
            reorderable
              ? (event) => {
                  draggedProject.current = project.id;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('application/x-being-project', project.id);
                }
              : undefined
          }
          onDragEnd={reorderable ? clearDrag : undefined}
          ref={selected && !matches ? selectionRef : undefined}
          {...menu}
          onClick={() => selectProject(project.id)}
        >
          <WorkIcon
            name={project.id === 'unassigned' ? 'list' : 'project'}
            width="14"
            height="14"
          />
          <span>{project.name}</span>
        </button>
        <WorkIconButton
          className={styles.projectMore}
          icon="more"
          compact
          label={t('moreProjectActionsForName', { name: project.name })}
          title={t('moreProjectActions')}
          {...menu}
          aria-expanded={openProjectMenu === 'project:' + project.id}
          onClick={menu.onContextMenu}
        />
      </div>
    );
  };

  return (
    <section className={styles.projects} aria-label={matches ? t('searchResults') : t('project')}>
      {!matches && (
        <header>
          <h2 className={styles.sectionHeading}>{t('project')}</h2>
          <div className={styles.projectHeadingActions}>
            {canSort && (
              <WorkFieldPicker
                label={t('projectOrder')}
                description={t('projectOrder')}
                iconOnly
                width={176}
                className={styles.projectSort}
                value={navigation.sort}
                options={projectSortOptions()}
                onChange={(sort) => saveNavigation({ ...navigation, sort })}
              >
                <WorkIcon name="more" width="16" height="16" />
              </WorkFieldPicker>
            )}
            <WorkIconButton
              icon="add"
              compact
              label={t('newProject')}
              aria-haspopup="dialog"
              onClick={add}
            />
          </div>
        </header>
      )}
      <nav
        ref={treeRef}
        className={styles.projectTree}
        aria-label={matches ? t('workSearchResults') : t('projects')}
      >
        {matches ? (
          <>
            {searchAction && (
              <WorkButton
                className={styles.applySidebarSearch}
                compact
                icon="filter"
                onClick={searchAction.run}
              >
                {searchAction.label}
              </WorkButton>
            )}
            {matches.projects.length > 0 && (
              <section className={styles.projectSearchGroup} aria-label={t('matchingProjects')}>
                <h3>{t('project')}</h3>
                {matches.projects.map(projectRow)}
              </section>
            )}
            {matches.tasks.length > 0 && (
              <section className={styles.projectSearchGroup} aria-label={t('matchingTasks')}>
                <h3>{commonText('task')}</h3>
                <ul>
                  {matches.tasks.map(({ item, path }) => (
                    <li key={item.id}>{taskButton(item, path)}</li>
                  ))}
                </ul>
              </section>
            )}
            {otherMatches.map(({ label, rows }) => (
              <section
                className={styles.projectSearchGroup}
                key={label}
                aria-label={t('matchingGroup', { label })}
              >
                <h3>{label}</h3>
                <ul>
                  {rows.map((row) => (
                    <li key={row.id} className={styles.sidebarRow}>
                      <button
                        type="button"
                        className={styles.projectTaskButton}
                        data-work-tree-item={row.id}
                        aria-label={row.title}
                        aria-description={row.description}
                        title={[row.title, row.description].filter(Boolean).join('\n')}
                        {...row.menu}
                        onClick={row.open}
                      >
                        <WorkIcon name={row.icon} width="14" height="14" />
                        <span>
                          <span>{row.title}</span>
                          {row.description && <small>{row.description}</small>}
                        </span>
                      </button>
                      {row.menu && (
                        <WorkIconButton
                          className={styles.projectMore}
                          icon="more"
                          compact
                          label={t('actionsForTitle', { title: row.title })}
                          {...row.menu}
                          onClick={row.menu.onContextMenu}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {historyStatus && (
              <p className={styles.sidebarSearchStatus} role="status">
                {historyStatus}
              </p>
            )}
            {!historyStatus &&
              !matches.projects.length &&
              !matches.tasks.length &&
              !otherMatches.length && <EmptyResults quiet compact title={t('noSearchResults')} />}
          </>
        ) : (
          sortedProjects.map(projectRow)
        )}
      </nav>
    </section>
  );
}
