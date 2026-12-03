import { Icon } from '../../shared/icons/icon';
import { WorkGraph } from '../../shared/components/work-graph';
import { workTaskOwner, workStages, type WorkItem } from '../../../shared/work';
import type { WorkProject } from '../../../shared/types';
import { WorkStageMark } from './work-stage-mark';
import { WorkExecutorMark } from './work-executor-mark';
import styles from './work.module.scss';

export function WorkTopology({ items, projects, open }: { items: WorkItem[]; projects: WorkProject[]; open: (id: string) => void }) {
  const tasks = new Map(items.map(item => [item.id, item]));
  const edges: [string, string][] = [];
  for (const item of items) {
    if (item.parentId && tasks.get(item.parentId)?.wakeup?.kind === 'children_done') edges.push([item.id, item.parentId]);
    if (item.wakeup?.kind === 'task_done' && tasks.has(item.wakeup.itemId)) edges.push([item.wakeup.itemId, item.id]);
  }
  const pausedTargets = new Set(edges.map(([, to]) => to).filter(id => tasks.get(id)!.wakeup?.status === 'paused'));
  const parents = new Map(items.map(item => [item.id, new Set<string>()]));
  const children = new Map(items.map(item => [item.id, new Set<string>()]));
  for (const [from, to] of edges) {
    parents.get(to)!.add(from);
    children.get(from)!.add(to);
  }

  // Place a task after all of its predecessors. Unresolved loops stay visible.
  const remaining = new Map([...parents].map(([id, ids]) => [id, ids.size]));
  const independent = items.filter(item => !parents.get(item.id)!.size && !children.get(item.id)!.size);
  for (const item of independent) remaining.delete(item.id);
  let ready = [...remaining].filter(([, count]) => !count).map(([id]) => id);
  const columns: string[][] = [];
  while (ready.length) {
    columns.push(ready);
    const next: string[] = [];
    for (const id of ready) {
      remaining.delete(id);
      for (const child of children.get(id)!) {
        const count = remaining.get(child)! - 1;
        remaining.set(child, count);
        if (!count) next.push(child);
      }
    }
    ready = next;
  }
  if (remaining.size) columns.push([...remaining.keys()]);
  const projectMap = new Map(projects.map(project => [project.id, project]));
  const multipleProjects = new Set(items.map(item => item.projectId)).size > 1;
  const renderNode = (item: WorkItem) => {
    const project = projectMap.get(item.projectId);
    const { executor, review } = workTaskOwner(item, project?.rules);
    const predecessors = parents.get(item.id)!;
    const names = [...predecessors].map(id => tasks.get(id)!.title).join('、');
    const context = [multipleProjects && (project?.name || '未分配项目'), names && '前置任务　' + names].filter(Boolean).join(' · ');
    return <button key={item.id} type="button" className={styles.graphNode} data-stage={item.stage}
      title={[item.title, context].filter(Boolean).join('\n')} aria-label={[item.title, workStages[item.stage], context].filter(Boolean).join('，')}
      onClick={() => open(item.id)}>
      <span className={styles.nodeGlyph}><WorkStageMark stage={item.stage} /></span>
      <strong>{item.title}</strong>
      {item.description && <span className={styles.nodeDescription}>{item.description}</span>}
      <span className={styles.nodeStage}>{workStages[item.stage]}</span>
      {(executor || review || multipleProjects) && <span className={styles.nodeOwner}>
        {review && (executor ? '审核' : '人工验收')}{executor && <WorkExecutorMark executor={executor} showName />}
        {multipleProjects && <small>{project?.name || '未分配项目'}</small>}</span>}
    </button>;
  };
  return <section className={styles.topology} data-connected={edges.length > 0} aria-label="任务拓扑">
    <header><strong className={styles.topologyHeading}><Icon name="lucide-workflow" width="15" height="15" />{edges.length || !items.length ? '执行依赖' : '这些任务没有依赖关系'}</strong>
      {edges.length > 0 && <small>{edges.length} 条依赖{pausedTargets.size > 0 && <span className={styles.linkLegend}>虚线 · 自动接续已暂停</span>}</small>}</header>
    {!!remaining.size && <p role="status">存在循环关系，相关任务无法按先后顺序排列。</p>}
    {!!columns.length && <WorkGraph columns={columns} edges={edges} label="滚动查看任务关系" relation="dependency"
      edgeEnabled={(_, to) => !pausedTargets.has(to)} renderNode={id => renderNode(tasks.get(id)!)} />}
    {!!independent.length && <div className={styles.independent}>{columns.length > 0 && <h4>独立任务 <small>{independent.length}</small></h4>}
      <div>{independent.map(renderNode)}</div>
    </div>}
    {!items.length && <p>暂无任务。</p>}
  </section>;
}
