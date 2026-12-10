import { EmptyResults } from '../../shared/components/empty-results';
import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import * as Collapsible from '@radix-ui/react-collapsible';
import type { WorkProject } from '../../../shared/types';
import { workNeedsAttention, workTaskOwner, workStages, type WorkItem } from '../../../shared/work';
import { Icon } from '../../shared/icons/icon';
import { IconButton } from '../../shared/components/icon-button';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkStageMark } from './work-stage-mark';
import styles from './work.module.scss';

type MenuProps = Pick<ComponentProps<'button'>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;

export function WorkProjectTree({ projects, activeProjectId, selectedItemId, searchOpen, add, selectTask, selectProject, projectMenu, taskMenu }: {
  projects: Array<WorkProject & { items: WorkItem[]; total: number }>;
  activeProjectId: string; selectedItemId?: string; searchOpen: boolean;
  add: () => void; selectTask: (id: string) => void; selectProject: (id: string) => void;
  projectMenu: (project: WorkProject, toggle?: { expanded: boolean; run: () => void }) => MenuProps;
  taskMenu: (task: WorkItem) => MenuProps;
}) {
  const [activity, setActivity] = useState<{ id: string; stage: 'running' | 'attention' }>();
  const [query, setQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const needle = searchOpen ? query.trim().toLowerCase() : '';
  useLayoutEffect(() => {
    if (searchOpen) searchInput.current?.focus({ preventScroll: true });
  }, [searchOpen]);
  const matches = projects.flatMap(project => {
    const projectMatch = project.name.toLowerCase().includes(needle);
    const tasks = projectMatch ? project.items : project.items.filter(task =>
      task.title.toLowerCase().includes(needle) || task.workspace?.branch.toLowerCase().includes(needle));
    return projectMatch || tasks.length ? [{ project, tasks }] : [];
  });
  return <section className={styles.projects} aria-label="项目">
    <header><h2 className={styles.sectionHeading}>项目</h2><IconButton className={styles.secondaryButton} label="新建项目" aria-haspopup="dialog" onClick={add}><Icon name="chat-plus" width="16" height="16" /></IconButton></header>
    {searchOpen && <label className={`${styles.searchField} ${styles.projectSearch}`}>
      <Icon name="rail-search" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <input ref={searchInput} type="search" placeholder="查找项目或任务" aria-label="查找项目、任务或分支" value={query} onChange={event => setQuery(event.target.value)} />
    </label>}
    <nav className={styles.projectTree} aria-label="项目列表">{matches.map(({ project, tasks }) => {
      if (project.id === 'unassigned' && project.id !== activeProjectId && !needle) return null;
      const running = project.items.filter(task => task.stage === 'in_progress');
      const attention = project.items.filter(task => !task.id.startsWith('agent_') && workNeedsAttention(task));
      const filter = !needle && activity?.id === project.id ? activity.stage : undefined;
      const visible = filter === 'running' ? running : filter === 'attention' ? attention : tasks;
      const expanded = needle ? tasks.length > 0 : !!filter || (expandedProjects[project.id] ?? project.items.some(task => task.id === selectedItemId));
      const setExpanded = (open: boolean) => {
        if (filter) setActivity(undefined);
        setExpandedProjects(previous => ({ ...previous, [project.id]: open }));
      };
      return <Collapsible.Root key={project.id} open={expanded} onOpenChange={setExpanded}>
        <div className={styles.projectTreeHeader} data-selected={project.id === activeProjectId}>
          <button type="button" className={styles.projectName} aria-label={project.name}
            {...projectMenu(project, !needle && project.total ? { expanded, run: () => setExpanded(!expanded) } : undefined)}
            aria-pressed={project.id === activeProjectId}
            onClick={() => selectProject(project.id)}>
            <Icon name={project.id === 'unassigned' ? 'lucide-list' : 'lucide-folder'} width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <span>{project.name}</span>
          </button>
          {!needle && (running.length > 0 || attention.length > 0 || filter) && <div className={styles.projectActivity}>
            {(running.length > 0 || filter === 'running') && <button type="button" title={running.length + ' 项进行中'} aria-label={running.length + ' 项进行中'} aria-pressed={filter === 'running'} onClick={() =>
              setActivity(filter === 'running' ? undefined : { id: project.id, stage: 'running' })}><Icon name="activity-wait" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" />{running.length}</button>}
            {(attention.length > 0 || filter === 'attention') && <button type="button" data-attention title={attention.length + ' 项需关注（待审核或已阻塞）'} aria-label={attention.length + ' 项需关注'} aria-pressed={filter === 'attention'} onClick={() =>
              setActivity(filter === 'attention' ? undefined : { id: project.id, stage: 'attention' })}><Icon name="activity-error" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" /><span>需关注</span>{attention.length}</button>}
          </div>}
          {(needle || (!running.length && !attention.length && !filter)) && project.total > 0 && <small title={project.total + ' 项任务'}>{project.total}</small>}
          <Collapsible.Trigger type="button" aria-label={`${expanded ? '收起' : '展开'} ${project.name} 的任务`}
            disabled={!project.total || !!needle}>
            <Icon name="chat-chevron-right" width="12" height="12" />
          </Collapsible.Trigger>
        </div>
        <Collapsible.Content className={styles.projectDisclosure}>
          {filter && !visible.length && <EmptyResults compact title="当前没有这一状态的任务" description="切换状态可查看该项目的其他任务。" />}
          <ul className={styles.projectChildren}>{visible.map(task => {
            const { executor, review } = workTaskOwner(task, project.rules);
            return <li key={task.id}><button type="button" aria-current={task.id === selectedItemId ? 'page' : undefined}
              title={task.title} {...taskMenu(task)} onClick={() => selectTask(task.id)}>
              <WorkStageMark stage={task.stage} /><span><strong>{task.title}</strong><small title={task.workspace?.branch}>
                {workStages[task.stage]}{task.id.startsWith('agent_') && ' · 执行会话'}{review && (executor ? ' · 审核' : ' · 人工验收')}{task.workspace && ` · ${task.workspace.branch}`}
              </small></span>
              {executor && <WorkExecutorMark executor={executor} />}
            </button></li>;
          })}</ul>
        </Collapsible.Content>
      </Collapsible.Root>;
    })}</nav>
    {needle && !matches.length && <EmptyResults compact title="没有匹配的项目或任务" description="试试项目、任务或分支名称。"
      action={{ label: '清除搜索', onClick: () => { setQuery(''); searchInput.current?.focus(); } }} />}
  </section>;
}
