import { EmptyResults } from '../../shared/components/empty-results';
import { useState } from 'react';
import * as Collapsible from '@radix-ui/react-collapsible';
import type { WorkProject } from '../../../shared/types';
import { workActionStage, workStages, type WorkItem } from '../../../shared/work';
import { Icon } from '../../shared/icons/icon';
import { IconButton } from '../../shared/components/icon-button';
import { SourceIssueRow } from './plan-source/exported-controls';
import type { WorkTaskMenu } from './work-task-list';
import styles from './work.module.scss';
import sidebar from './plan-source/sidebar.module.scss';

export function WorkProjectTree({ taskMenuProps, projects, query, setQuery, activeProjectId, selectedItemId, adding, add, selectTask, selectProject, quiet = false }: {
  projects: Array<WorkProject & { items: WorkItem[]; total: number }>;
  taskMenuProps: WorkTaskMenu; query: string; setQuery: (value: string) => void;
  activeProjectId: string; selectedItemId?: string; adding: boolean; quiet?: boolean;
  add: () => void; selectTask: (id: string) => void; selectProject: (id: string) => void;
}) {
  const [activity, setActivity] = useState<{ id: string; stage: 'running' | 'attention' }>();
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [collapsedMatches, setCollapsedMatches] = useState<{ query: string; ids: string[] }>();
  const needle = query.trim().toLocaleLowerCase('zh-CN');
  const matches = projects.flatMap(project => {
    const projectMatch = project.name.toLocaleLowerCase('zh-CN').includes(needle);
    const tasks = project.items.filter(task => !task.archived && (projectMatch ||
      task.title.toLocaleLowerCase('zh-CN').includes(needle) || task.workspace?.branch.toLocaleLowerCase('zh-CN').includes(needle)));
    return projectMatch || tasks.length ? [{ project, tasks }] : [];
  });
  return <section aria-label={needle ? '搜索结果' : '项目'}>
    <header className={sidebar.sectionHeader}>
      <h2>{needle ? '搜索结果' : '项目'}</h2>
      {!needle && !quiet && <IconButton label={adding ? '正在添加项目' : '添加项目目录'}
        disabled={adding} onClick={add}><Icon name="lucide-plus" width="14" height="14" /></IconButton>}
    </header>
    <nav className={styles.projectTree} data-quiet={quiet && !needle || undefined} aria-label="项目列表">{matches.map(({ project, tasks }) => {
      const active = project.items.filter(task => !task.archived);
      const running = active.filter(task => task.executionFact === 'running');
      const attention = active.filter(task => ['blocked', 'review'].includes(workActionStage(task)));
      const filter = !needle && activity?.id === project.id ? activity.stage : undefined;
      const visible = filter === 'running' ? running : filter === 'attention' ? attention : tasks;
      const count = needle ? tasks.length : project.total;
      const collapsed = collapsedMatches?.query === needle ? collapsedMatches.ids : [];
      const showCount = count > 0 && (needle || (!running.length && !attention.length && !filter));
      const expanded = needle ? tasks.length > 0 && !collapsed.includes(project.id) : !!filter || (expandedProjects[project.id] ?? project.items.some(task => task.id === selectedItemId));
      return <Collapsible.Root key={project.id} open={expanded} onOpenChange={open => {
        if (needle) {
          setCollapsedMatches({ query: needle, ids: open ? collapsed.filter(id => id !== project.id) : [...collapsed, project.id] });
          return;
        }
        if (filter) setActivity(undefined);
        setExpandedProjects(previous => ({ ...previous, [project.id]: open }));
      }}>
        <div className={styles.projectTreeHeader} data-selected={project.id === activeProjectId && !selectedItemId}>
          <Collapsible.Trigger type="button" aria-label={`${expanded ? '收起' : '展开'} ${project.name} 的任务`}
            disabled={!tasks.length && !filter}>
            <Icon name="lucide-chevron-right" width="12" height="12" />
          </Collapsible.Trigger>
          <button type="button" className={styles.projectName} aria-label={project.name} aria-description={showCount ? `${count} ${needle ? '项匹配任务' : '项任务'}` : undefined} title={project.directory || undefined} aria-pressed={project.id === activeProjectId && !selectedItemId}
            onClick={() => selectProject(project.id)}>
            <Icon name="lucide-folder" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <span>{project.name}</span>
            {showCount && <small aria-hidden="true">{count}</small>}
          </button>
          {!needle && (running.length > 0 || attention.length > 0 || filter) && <div className={styles.projectActivity}>
            {(running.length > 0 || filter === 'running') && <button type="button" title={running.length + ' 项进行中'} aria-label={running.length + ' 项进行中'} aria-pressed={filter === 'running'} onClick={() =>
              setActivity(filter === 'running' ? undefined : { id: project.id, stage: 'running' })}><Icon name="activity-wait" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" />{running.length}</button>}
            {(attention.length > 0 || filter === 'attention') && <button type="button" data-attention title={attention.length + ' 项需关注（待审核或已阻塞）'} aria-label={attention.length + ' 项需关注'} aria-pressed={filter === 'attention'} onClick={() =>
              setActivity(filter === 'attention' ? undefined : { id: project.id, stage: 'attention' })}><Icon name="activity-error" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.6" />{!quiet && '需关注 '}{attention.length}</button>}
          </div>}
        </div>
        <Collapsible.Content className={styles.projectDisclosure}>
          {filter && !visible.length && <EmptyResults compact title="当前没有这一状态的任务" description="切换状态可查看该项目的其他任务。" />}
          <ul className={styles.projectChildren}>{visible.map(task => <li key={task.id}>
            <SourceIssueRow {...taskMenuProps(task)} aria-current={task.id === selectedItemId ? 'page' : undefined}
              title={task.title} aria-description={[workStages[workActionStage(task)], task.workspace?.branch].filter(Boolean).join(' · ')} onClick={() => selectTask(task.id)}>
              {task.title}
            </SourceIssueRow>
          </li>)}</ul>
        </Collapsible.Content>
      </Collapsible.Root>;
    })}</nav>
    {needle && !matches.length && <EmptyResults compact title="没有匹配的项目或任务" description="试试项目、任务或分支名称。"
      action={{ label: '清除搜索', onClick: () => setQuery('') }} />}
  </section>;
}
