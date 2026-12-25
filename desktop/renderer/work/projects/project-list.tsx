import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { localized, localeTag } from '../../../shared/i18n';
import { EmptyResults } from '../../shared/components/empty-results';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from 'react';
import type { WorkProject } from '../../../shared/work/types';
import { workStages, type WorkItem } from '../../../shared/work/domain';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import { WorkButton, WorkIconButton } from '../components/controls';
import { WorkMenuSetting, WorkPopover } from '../components/picker';
import toolbar from '../tasks/task-toolbar.module.scss';
import { WorkRunStatusIcon, WorkStageMark } from '../tasks/stage-mark';
import type { ProjectSession } from '../models/session-history';
import { workStatus } from '../../../shared/work/view';
import { WorkExecutorMark } from '../sessions/executor-mark';
import { ProjectOrder, SortableProject, type ProjectHandle } from './project-sort';
import sessionStyles from './project-sessions.module.scss';
import styles from '../work.module.scss';

type MenuProps = Pick<
  ComponentProps<'button'>,
  'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'
>;
type ProjectWithSessions = WorkProject & { sessions: ProjectSession[] };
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
const defaultDisplay = { sessions: false, status: true, model: true, time: true };
type ProjectDisplay = typeof defaultDisplay;
type ProjectNavigation = {
  sort: ProjectSort;
  order: string[];
  expanded: string[];
  display: ProjectDisplay;
  collapsed: boolean;
};
const projectNamesOrder = localized(
  () => new Intl.Collator(localeTag, { numeric: true, sensitivity: 'base' }),
);

function sessionAge(now: number, timestamp: number) {
  const minutes = Math.floor((now - timestamp) / 60_000);
  if (minutes < 1) return t('sessionNow');
  if (minutes < 60) return t('sessionMinutes', { count: minutes });
  if (minutes < 1440) return t('sessionHours', { count: Math.floor(minutes / 60) });
  return t('sessionDays', { count: Math.floor(minutes / 1440) });
}

function readProjectNavigation(key: string): ProjectNavigation {
  try {
    const saved = JSON.parse(
      localStorage.getItem(key) || 'null',
    ) as Partial<ProjectNavigation> | null;
    const sort =
      projectSortOptions().find((option) => option.value === saved?.sort)?.value ?? 'manual';
    const display = { ...defaultDisplay };
    for (const key of Object.keys(display) as (keyof ProjectDisplay)[]) {
      const value = saved?.display?.[key];
      if (typeof value === 'boolean') display[key] = value;
    }
    return {
      sort,
      display,
      collapsed: saved?.collapsed === true,
      expanded: Array.isArray(saved?.expanded)
        ? saved.expanded.filter((id) => typeof id === 'string')
        : [],
      order: Array.isArray(saved?.order) ? saved.order.filter((id) => typeof id === 'string') : [],
    };
  } catch {
    return { sort: 'manual', order: [], expanded: [], collapsed: false, display: defaultDisplay };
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
  openMenuId,
  selectedSessionId,
  selectSession,
  sessionMenu,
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
  projects: ProjectWithSessions[];
  activeProjectId: string;
  openMenuId?: string;
  selectedSessionId?: string;
  selectSession: (id: string) => void;
  sessionMenu: (id: string, title: string) => MenuProps;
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

  const needle = query.trim().toLowerCase();
  const preferencesKey = 'beings:work-project-navigation:' + endpoint;
  const [navigation, setNavigation] = useState(() => readProjectNavigation(preferencesKey));
  const { display, collapsed } = navigation;
  const displayId = useId();
  const treeId = useId();
  const [displayOpen, setDisplayOpen] = useState(false);
  const [now, setNow] = useState(Date.now);
  const showTimes = visible && !collapsed && !needle && display.sessions && display.time;
  useEffect(() => {
    if (!showTimes) return;
    const update = () => setNow(Date.now());
    update();
    const timer = window.setInterval(update, 60_000);
    return () => window.clearInterval(timer);
  }, [showTimes]);
  const saveNavigation = (next: ProjectNavigation) => {
    try {
      localStorage.setItem(preferencesKey, JSON.stringify(next));
      setNavigation(next);
    } catch (error) {
      reportError(error);
    }
  };
  const displaySwitch = (key: keyof ProjectDisplay, label: string) => (
    <label className={toolbar.switch}>
      {label}
      <input
        type="checkbox"
        role="switch"
        checked={display[key]}
        onChange={(event) =>
          saveNavigation({ ...navigation, display: { ...display, [key]: event.target.checked } })
        }
      />
    </label>
  );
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
  const sortableIds = useMemo(() => {
    if (!visible || collapsed || needle || navigation.sort !== 'manual') return [];
    const ids = sortedProjects.map(({ id }) => id).filter((id) => id !== 'unassigned');
    return ids.length > 1 ? ids : [];
  }, [visible, collapsed, needle, navigation.sort, sortedProjects]);
  useLayoutEffect(() => {
    if (!visible || (collapsed && !needle)) return;
    const frame = requestAnimationFrame(() => {
      const list = treeRef.current;
      const button =
        list?.querySelector<HTMLButtonElement>('[data-work-tree-session][aria-current]') ??
        list?.querySelector<HTMLButtonElement>('[data-work-tree-project][aria-current]');
      if (!list || !button) return;
      const row = button.getBoundingClientRect();
      const viewport = list.getBoundingClientRect();
      if (row.top < viewport.top) list.scrollTop += row.top - viewport.top;
      else if (row.bottom > viewport.bottom) list.scrollTop += row.bottom - viewport.bottom;
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, activeProjectId, selectedSessionId, needle, collapsed]);

  const matches = useMemo(() => {
    if (!needle) return undefined;
    const matchingProjects: ProjectWithSessions[] = [];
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
  const projectRow = (project: ProjectWithSessions, handle?: ProjectHandle) => {
    const selected = project.id === activeProjectId;
    const menu = projectMenu(project);
    return (
      <div key={project.id} className={styles.sidebarRow}>
        <button
          type="button"
          className={styles.sidebarItem}
          data-work-tree-project={project.id}
          aria-label={project.name}
          title={project.name}
          aria-current={selected ? 'page' : undefined}
          {...menu}
          {...handle}
          onKeyDown={(event) => {
            menu.onKeyDown?.(event);
            if (!event.defaultPrevented) handle?.onKeyDown?.(event);
          }}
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
          aria-expanded={openMenuId === 'project:' + project.id}
          onClick={menu.onContextMenu}
        />
      </div>
    );
  };

  const sessionRows = (project: ProjectWithSessions) => {
    const { sessions } = project;
    if (!display.sessions || !sessions.length) return null;
    const multiple = sessions.length > 1;
    const expanded = !multiple || navigation.expanded.includes(project.id);
    return (
      <div className={sessionStyles.sessions}>
        {multiple && (
          <button
            className={sessionStyles.summary}
            type="button"
            aria-label={t('projectSessions', { name: project.name })}
            aria-description={t('sessionCount', { sessions: sessions.length })}
            aria-expanded={expanded}
            onClick={() => {
              const ids = expanded
                ? navigation.expanded.filter((id) => id !== project.id)
                : [...navigation.expanded, project.id];
              saveNavigation({ ...navigation, expanded: ids });
            }}
          >
            {!expanded &&
              [
                ...new Set(
                  sessions.map(({ run }) => run.runtimeExecutor || run.executor || 'internal'),
                ),
              ]
                .slice(0, 3)
                .map((executor) => <WorkExecutorMark key={executor} executor={executor} />)}
            <span>{t('sessionCount', { sessions: sessions.length })}</span>
            <WorkIcon name={expanded ? 'chevron-down' : 'chevron-right'} width="14" height="14" />
          </button>
        )}
        {expanded &&
          sessions.map((session) => {
            const { id, run, number } = session;
            const title = number
              ? t('sessionSessionnumber', { sessionNumber: number }) + ' · ' + session.title
              : session.title;
            const active = selectedSessionId === id;
            const actions = sessionMenu(id, title);
            const time = new Date(run.endedAt ?? run.createdAt);
            const description = [
              workStatus[run.status],
              run.modelSelection?.model,
              time.toLocaleString(localeTag),
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              <div className={sessionStyles.row} key={id}>
                <button
                  type="button"
                  className={sessionStyles.session}
                  data-work-tree-session={id}
                  aria-current={active || undefined}
                  aria-description={description}
                  title={title + '\n' + description}
                  {...actions}
                  onClick={() => selectSession(id)}
                >
                  {display.status && <WorkRunStatusIcon status={run.status} />}
                  <WorkExecutorMark executor={run.runtimeExecutor || run.executor || 'internal'} />
                  <span className={sessionStyles.title}>{title}</span>
                  {display.model && run.modelSelection?.model && (
                    <span className={sessionStyles.model} aria-hidden="true" translate="no">
                      {run.modelSelection.model}
                    </span>
                  )}
                  {display.time && (
                    <time dateTime={time.toISOString()} aria-hidden="true">
                      {sessionAge(now, time.getTime())}
                    </time>
                  )}
                </button>
                <WorkIconButton
                  compact
                  className={sessionStyles.more}
                  icon="more"
                  label={t('actionsForTitle', { title })}
                  {...actions}
                  aria-expanded={openMenuId === 'session:' + id}
                  onClick={actions.onContextMenu}
                />
              </div>
            );
          })}
      </div>
    );
  };

  return (
    <section className={styles.projects} aria-label={matches ? t('searchResults') : t('project')}>
      {!matches && (
        <header>
          <h2 className={styles.sectionHeading}>
            <button
              type="button"
              className={styles.projectToggle}
              aria-expanded={!collapsed}
              aria-controls={treeId}
              onClick={() => saveNavigation({ ...navigation, collapsed: !collapsed })}
            >
              {t('project')}
              <WorkIcon
                name={collapsed ? 'chevron-right' : 'chevron-down'}
                width="14"
                height="14"
              />
            </button>
          </h2>
          <div className={styles.projectHeadingActions}>
            <WorkIconButton
              icon="display"
              compact
              label={t('projectDisplaySettings')}
              aria-haspopup="dialog"
              aria-expanded={displayOpen}
              popoverTarget={displayId}
            />
            <WorkPopover
              id={displayId}
              label={t('projectDisplaySettings')}
              className={toolbar.displayMenu}
              initialFocus="button:enabled"
              onOpenChange={setDisplayOpen}
            >
              <WorkMenuSetting
                label={t('projectOrder')}
                value={navigation.sort}
                options={projectSortOptions()}
                onChange={(sort) => saveNavigation({ ...navigation, sort })}
              />
              {displaySwitch('sessions', t('runSessions'))}
              {display.sessions && (
                <fieldset className={toolbar.displayOptions}>
                  <legend>{t('sessionDetails')}</legend>
                  {displaySwitch('status', t('runStatus'))}
                  {displaySwitch('model', t('model'))}
                  {displaySwitch('time', t('sessionTime'))}
                </fieldset>
              )}
            </WorkPopover>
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
      <ProjectOrder
        ids={sortableIds}
        onChange={(order) => saveNavigation({ ...navigation, order })}
        preview={(id) => {
          const project = sortedProjects.find((row) => row.id === id);
          return (
            project && (
              <>
                {projectRow(project)}
                {sessionRows(project)}
              </>
            )
          );
        }}
      >
        <nav
          id={treeId}
          hidden={collapsed && !matches}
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
                  {matches.projects.map((project) => projectRow(project))}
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
            !collapsed &&
            sortedProjects.map((project) => {
              const sessions = sessionRows(project);
              if (sortableIds.length && project.id !== 'unassigned') {
                return (
                  <SortableProject
                    key={project.id}
                    id={project.id}
                    row={(handle) => projectRow(project, handle)}
                    sessions={sessions}
                  />
                );
              }
              return sessions ? (
                <div key={project.id} className={styles.projectGroup}>
                  {projectRow(project)}
                  {sessions}
                </div>
              ) : (
                projectRow(project)
              );
            })
          )}
        </nav>
      </ProjectOrder>
    </section>
  );
}
