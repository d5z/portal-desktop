import { EmptyResults } from '../../shared/components/empty-results';
import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import type { WorkProject } from '../../../shared/types';
import { workStages, type WorkItem } from '../../../shared/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkIconButton } from './work-button';
import { WorkSearchField } from './work-search-field';
import { WorkStageMark } from './work-stage-mark';
import styles from './work.module.scss';

type MenuProps = Pick<ComponentProps<'button'>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;
type ProjectWithItems = WorkProject & { items: WorkItem[] };
type SearchHit = { item: WorkItem; path: string };

export function WorkProjectList({ projects, activeProjectId, selectedItemId, visible, searchOpen, add, selectTask, selectProject, projectMenu, taskMenu }: {
  projects: ProjectWithItems[];
  activeProjectId: string;
  selectedItemId?: string;
  visible: boolean;
  searchOpen: boolean;
  add: () => void;
  selectTask: (id: string) => void;
  selectProject: (id: string) => void;
  projectMenu: (project: WorkProject) => MenuProps;
  taskMenu: (task: WorkItem) => MenuProps;
}) {
  const [query, setQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLElement>(null);
  const selectionRef = useRef<HTMLButtonElement>(null);
  const needle = searchOpen ? query.trim().toLowerCase() : '';
  useLayoutEffect(() => {
    if (visible && searchOpen) searchInput.current?.focus({ preventScroll: true });
  }, [visible, searchOpen]);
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
  }, [visible, selectedItemId, activeProjectId, needle]);

  const matches = useMemo(() => {
    if (!needle) return undefined;
    const matchingProjects: ProjectWithItems[] = [];
    const tasks: SearchHit[] = [];
    const sessions: SearchHit[] = [];
    for (const project of projects) {
      if (project.name.toLowerCase().includes(needle)) matchingProjects.push(project);
      const byId = new Map(project.items.map(item => [item.id, item]));
      for (const item of project.items) {
        const titleMatches = item.title.toLowerCase().includes(needle);
        const branch = item.workspace?.branch;
        if (!titleMatches && !branch?.toLowerCase().includes(needle)) continue;
        const path: string[] = [];
        let parent = byId.get(item.parentId);
        while (parent) {
          path.push(parent.title);
          parent = byId.get(parent.parentId);
        }
        path.push(project.name);
        path.reverse();
        if (!titleMatches && branch) path.push(branch);
        (item.id.startsWith('work_') ? tasks : sessions).push({ item, path: path.join(' › ') });
      }
    }
    return { projects: matchingProjects, tasks, sessions };
  }, [needle, projects]);

  const taskButton = (item: WorkItem, path: string) => {
    const selected = item.id === selectedItemId;
    const session = !item.id.startsWith('work_');
    const description = [session && '执行会话', workStages[item.stage], path].filter(Boolean).join('，');
    return <button type="button" className={styles.projectTaskButton} ref={selected ? selectionRef : undefined}
      data-work-tree-item={item.id} aria-current={selected ? 'page' : undefined} aria-label={item.title}
      aria-description={description} title={item.title + '\n' + path}
      {...taskMenu(item)} onClick={() => selectTask(item.id)}>
      {session
        ? <WorkIcon name="session" width="14" height="14" />
        : <WorkStageMark stage={item.stage} />}
      <span><span>{item.title}</span><small>{path}</small></span>
    </button>;
  };
  const projectRow = (project: WorkProject) => {
    const selected = project.id === activeProjectId;
    const menu = projectMenu(project);
    return <div key={project.id} className={styles.projectTreeHeader} data-project-active={selected || undefined}>
      <button type="button" className={styles.projectName} data-work-tree-project={project.id} aria-label={project.name} title={project.name}
        aria-current={selected ? (selectedItemId ? 'location' : 'page') : undefined}
        ref={selected && !matches ? selectionRef : undefined} {...menu} onClick={() => selectProject(project.id)}>
        <WorkIcon name={project.id === 'unassigned' ? 'list' : 'folder'} width="14" height="14" />
        <span>{project.name}</span>
      </button>
      <WorkIconButton className={styles.projectMore} icon="more" compact label={project.name + ' 的更多项目操作'} title="更多项目操作"
        {...menu} onClick={menu.onContextMenu} />
    </div>;
  };

  return <section className={styles.projects} aria-label="项目">
    <header><h2 className={styles.sectionHeading}>项目</h2><WorkIconButton icon="add" compact label="新建项目" aria-haspopup="dialog" onClick={add} /></header>
    {searchOpen && <WorkSearchField className={styles.projectSearch} clear={query ? () => setQuery('') : undefined} clearLabel="清除项目搜索">
      <input ref={searchInput} type="search" placeholder="查找项目或任务" aria-label="查找项目、任务或分支" value={query}
        onChange={event => setQuery(event.target.value)} onKeyDown={event => {
          if (event.key !== 'Escape' || !query || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          setQuery('');
        }} />
    </WorkSearchField>}
    <nav ref={treeRef} className={styles.projectTree} aria-label={matches ? '项目与任务搜索结果' : '项目列表'}>
      {matches ? <>
        {matches.projects.length > 0 && <section className={styles.projectSearchGroup} aria-label="匹配项目">
          <h3>项目</h3>
          {matches.projects.map(projectRow)}
        </section>}
        {([['任务', matches.tasks], ['执行会话', matches.sessions]] as const).map(([label, hits]) => hits.length > 0 &&
          <section className={styles.projectSearchGroup} key={label} aria-label={`匹配${label}`}>
            <h3>{label}</h3>
            <ul>{hits.map(({ item, path }) => <li key={item.id}>{taskButton(item, path)}</li>)}</ul>
          </section>)}
        {!matches.projects.length && !matches.tasks.length && !matches.sessions.length &&
          <EmptyResults quiet compact title="没有匹配的项目或任务" description="试试项目、任务或分支名称。"
            action={{ label: '清除搜索', onClick: () => { setQuery(''); searchInput.current?.focus(); } }} />}
      </> : projects.filter(project => project.id !== 'unassigned' || activeProjectId === project.id).map(projectRow)}
    </nav>
  </section>;
}
