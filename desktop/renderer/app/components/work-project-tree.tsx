import { EmptyResults } from '../../shared/components/empty-results';
import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import * as Collapsible from '@radix-ui/react-collapsible';
import type { WorkProject } from '../../../shared/types';
import { workCompletion, workStages, type WorkItem } from '../../../shared/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import { WorkIconButton } from './work-button';
import { WorkProgress } from './work-progress';
import { WorkSearchField } from './work-search-field';
import { WorkStageMark } from './work-stage-mark';
import styles from './work.module.scss';

type MenuProps = Pick<ComponentProps<'button'>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;
type TaskNode = { item: WorkItem; children: TaskNode[] };
type ProjectGroup = { project: WorkProject; roots: TaskNode[]; nodes: Map<string, TaskNode>; completion: ReturnType<typeof workCompletion> };
type SearchHit = { item: WorkItem; path: string };

export function WorkProjectTree({ projects, activeProjectId, selectedItemId, visible, searchOpen, expandedBranches, setExpanded, add, selectTask, selectProject, projectMenu, taskMenu }: {
  projects: Array<WorkProject & { items: WorkItem[] }>;
  activeProjectId: string;
  selectedItemId?: string;
  visible: boolean;
  searchOpen: boolean;
  expandedBranches: ReadonlySet<string>;
  setExpanded: (ids: readonly string[], open: boolean) => void;
  add: () => void;
  selectTask: (id: string) => void;
  selectProject: (id: string) => void;
  projectMenu: (project: WorkProject, toggle?: { expanded: boolean; run: () => void }) => MenuProps;
  taskMenu: (task: WorkItem) => MenuProps;
}) {
  const [query, setQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLElement>(null);
  const selectionRef = useRef<HTMLButtonElement>(null);
  const revealed = useRef<{ itemId?: string; branches: string[] }>({ branches: [] });
  const needle = searchOpen ? query.trim().toLowerCase() : '';
  useLayoutEffect(() => {
    if (visible && searchOpen) searchInput.current?.focus({ preventScroll: true });
  }, [visible, searchOpen]);
  const tree = useMemo(() => projects.map(project => {
    const nodes = new Map<string, TaskNode>(project.items.map(item => [item.id, { item, children: [] }]));
    const roots: TaskNode[] = [];
    for (const node of nodes.values()) {
      const parent = nodes.get(node.item.parentId);
      (parent?.children ?? roots).push(node);
    }
    const completion = workCompletion(project.items.filter(item => item.id.startsWith('work_') && !item.parentId));
    return { project, roots, nodes, completion };
  }), [projects]);
  const owner = selectedItemId ? tree.find(group => group.nodes.has(selectedItemId)) : undefined;
  const currentBranches = useMemo(() => {
    if (!owner || !selectedItemId) return [];
    const branches = [owner.project.id];
    let parent = owner.nodes.get(owner.nodes.get(selectedItemId)!.item.parentId);
    while (parent) {
      branches.push(parent.item.id);
      parent = owner.nodes.get(parent.item.parentId);
    }
    return branches;
  }, [owner, selectedItemId]);
  useLayoutEffect(() => {
    const previous = revealed.current;
    if (previous.itemId === selectedItemId && previous.branches.length === currentBranches.length &&
        previous.branches.every((id, index) => id === currentBranches[index])) return;
    revealed.current = { itemId: selectedItemId, branches: currentBranches };
    if (currentBranches.length) setExpanded(currentBranches, true);
  }, [currentBranches, selectedItemId, setExpanded]);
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
  }, [visible, selectedItemId, activeProjectId, needle, owner?.project.id]);

  const matches = useMemo(() => {
    if (!needle) return undefined;
    const projects: ProjectGroup[] = [];
    const tasks: SearchHit[] = [];
    const sessions: SearchHit[] = [];
    for (const group of tree) {
      if (group.project.name.toLowerCase().includes(needle)) projects.push(group);
      for (const { item } of group.nodes.values()) {
        const titleMatches = item.title.toLowerCase().includes(needle);
        const branch = item.workspace?.branch;
        if (!titleMatches && !branch?.toLowerCase().includes(needle)) continue;
        const path: string[] = [];
        let parent = group.nodes.get(item.parentId);
        while (parent) {
          path.push(parent.item.title);
          parent = group.nodes.get(parent.item.parentId);
        }
        path.push(group.project.name);
        path.reverse();
        if (!titleMatches && branch) path.push(branch);
        (item.id.startsWith('work_') ? tasks : sessions).push({ item, path: path.join(' › ') });
      }
    }
    return { projects, tasks, sessions };
  }, [needle, tree]);

  const taskButton = (item: WorkItem, path?: string) => {
    const selected = item.id === selectedItemId;
    const session = !item.id.startsWith('work_');
    const containsCurrent = !path && currentBranches.includes(item.id);
    const description = [session && '执行会话', workStages[item.stage], containsCurrent && '包含当前打开的子任务', path].filter(Boolean).join('，');
    return <button type="button" className={styles.projectTaskButton} ref={selected ? selectionRef : undefined}
      data-work-tree-item={item.id} aria-current={selected ? 'page' : undefined} aria-label={item.title}
      aria-description={description} title={path ? item.title + '\n' + path : item.title}
      {...taskMenu(item)} onClick={() => selectTask(item.id)}>
      {session
        ? <WorkIcon name="session" width="14" height="14" />
        : <WorkStageMark stage={item.stage} />}
      <span><span>{item.title}</span>{path && <small>{path}</small>}</span>
    </button>;
  };
  const renderTasks = (nodes: readonly TaskNode[]): ReactNode => <ul className={styles.projectChildren}>{nodes.map(({ item, children }) => {
    const expanded = expandedBranches.has(item.id);
    return <Collapsible.Root asChild key={item.id} open={expanded} onOpenChange={open => setExpanded([item.id], open)}>
      <li>
        <div className={styles.projectTaskRow}>
          {children.length > 0 && <Collapsible.Trigger type="button" className={styles.projectToggle}
            aria-label={`${expanded ? '收起' : '展开'} ${item.title} 的子任务`}>
            <WorkIcon name="chevron-right" width="10" height="10" />
          </Collapsible.Trigger>}
          {taskButton(item)}
        </div>
        {children.length > 0 && <Collapsible.Content className={styles.projectDisclosure}>
          {renderTasks(children)}
        </Collapsible.Content>}
      </li>
    </Collapsible.Root>;
  })}</ul>;

  const projectRow = ({ project, roots, completion }: ProjectGroup, disclosure: boolean) => {
    const expanded = expandedBranches.has(project.id);
    const canExpand = disclosure && roots.length > 0;
    const selected = project.id === activeProjectId;
    const current = selected ? (selectedItemId ? 'ancestor' : 'page') : undefined;
    const menu = projectMenu(project, canExpand ? { expanded, run: () => setExpanded([project.id], !expanded) } : undefined);
    const progress = completion.total > 0 && project.id !== 'unassigned';
    return <div className={styles.projectTreeHeader} data-project-active={selected || undefined}>
      <button type="button" className={styles.projectName} data-work-tree-project={project.id} aria-label={project.name} title={project.name}
        aria-current={current === 'page' ? 'page' : undefined}
        aria-description={current === 'ancestor' ? '包含当前打开的事项' : undefined}
        ref={selected && !selectedItemId ? selectionRef : undefined}
        {...menu} onClick={() => selectProject(project.id)}>
        <WorkIcon name={project.id === 'unassigned' ? 'list' : 'folder'} width="14" height="14" />
        <span>{project.name}</span>
      </button>
      <div className={styles.projectRowActions}>
        {progress && <span className={styles.projectProgress}><WorkProgress completion={completion} scope="project" iconOnly /></span>}
        {canExpand && <Collapsible.Trigger type="button" className={styles.projectToggle}
          aria-label={`${expanded ? '收起' : '展开'} ${project.name} 的任务`}>
          <WorkIcon name="chevron-right" width="10" height="10" />
        </Collapsible.Trigger>}
        <WorkIconButton className={styles.projectMore} icon="more" compact label={`${project.name} 的更多项目操作`} title="更多项目操作"
          {...menu} onClick={menu.onContextMenu} />
      </div>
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
          {matches.projects.map(group => <div key={group.project.id}>{projectRow(group, false)}</div>)}
        </section>}
        {([['任务', matches.tasks], ['执行会话', matches.sessions]] as const).map(([label, hits]) => hits.length > 0 &&
          <section className={styles.projectSearchGroup} key={label} aria-label={`匹配${label}`}>
            <h3>{label}</h3>
            <ul>{hits.map(({ item, path }) => <li key={item.id}>{taskButton(item, path)}</li>)}</ul>
          </section>)}
        {!matches.projects.length && !matches.tasks.length && !matches.sessions.length &&
          <EmptyResults quiet compact title="没有匹配的项目或任务" description="试试项目、任务或分支名称。"
            action={{ label: '清除搜索', onClick: () => { setQuery(''); searchInput.current?.focus(); } }} />}
      </> : tree.map(group => {
        const id = group.project.id;
        if (id === 'unassigned' && activeProjectId !== id) return null;
        return <Collapsible.Root key={id} className={styles.projectBranch} open={expandedBranches.has(id)} onOpenChange={open => setExpanded([id], open)}>
          {projectRow(group, true)}
          {group.roots.length > 0 && <Collapsible.Content className={styles.projectDisclosure}>
            {renderTasks(group.roots)}
          </Collapsible.Content>}
        </Collapsible.Root>;
      })}
    </nav>
  </section>;
}
