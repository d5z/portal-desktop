import type { CSSProperties } from 'react';
import type { SceneTask, WorkProject } from '../../../../shared/types';
import type { WorkAgentDescriptor } from '../../../../shared/work-executor';
import type { WorkItem } from '../../../../shared/work';
import { Icon } from '../../../shared/icons/icon';
import styles from './agent-router.module.scss';

// Filled cells of the four 3 × 3 marks in the Agent Router export.
const marks = ['111111111', '111010111', '010101101', '010111101'];
function DotMark({ index }: { index: number }) {
  return <span className={styles.mark} aria-hidden="true"><svg viewBox="0 0 12 12" width="12" height="12">
    {[...marks[index]].map((cell, i) => cell === '1' && <circle key={i} cx={1.5 + i % 3 * 4.5} cy={1.5 + Math.floor(i / 3) * 4.5} r="1.5" fill="currentColor" />)}
  </svg></span>;
}

export function AgentRouter({ project, agents, tasks, items, executor, reviewer, saving, onChoose, onEdit }: {
  project: WorkProject; agents: WorkAgentDescriptor[]; tasks: SceneTask[]; items: WorkItem[];
  executor: string; reviewer: string; saving: boolean; onChoose: (id: string) => void;
  onEdit: (node: 'executor' | 'reviewer') => void;
}) {
  const projectItems = items.filter(item => item.projectId === project.id);
  const byRun = new Map(projectItems.flatMap(item => item.runIds.map(id => [id, item] as const)));
  const active = tasks.filter(task => (task.status === 'queued' || task.status === 'running') &&
    (task.projectId ? task.projectId === project.id : byRun.has(task.id) || !!project.directory && task.workdir === project.directory))
    .sort((a, b) => a.createdAt - b.createdAt);
  const queue = active.filter(task => task.status === 'queued');
  const incoming = queue[0] ?? active[0];
  const title = (task: SceneTask) => byRun.get(task.id)?.title || task.workBinding?.taskTitle || task.brief?.split('\n')[0] || task.userMessage || '执行记录';
  const brief = incoming?.brief?.trim();
  const description = incoming
    ? byRun.get(incoming.id)?.description || (brief?.startsWith(title(incoming) + '\n') ? brief.slice(title(incoming).length).trim() : brief)
    : project.description;
  const lanes = new Map(agents.map(agent => [agent.id, agent]));
  for (const task of active) {
    const id = task.executor || 'internal';
    if (!lanes.has(id)) lanes.set(id, { id, name: id === 'internal' ? '内置执行器' : id, available: false });
  }
  const available = agents.filter(agent => agent.available && agent.canExecute !== false);
  const selected = executor ? lanes.get(executor)?.name || executor : '由 Being 按任务选择';
  const laneCount = Math.max(1, lanes.size);
  return <div role="region" className={styles.board} aria-label="项目任务分派" data-pencil-name="Agent Router">
    <header className={styles.header}>
      <strong className={styles.heading}>{project.name}</strong>
      <span className={styles.count}>{queue.length} 排队中</span>
      <span className={styles.muted}>{active.length - queue.length} 执行中</span>
    </header>
    <div className={styles.viewport} role="region" aria-label="任务分派画布" tabIndex={0}>
      <div className={styles.canvas} data-three-lanes={lanes.size === 3 || undefined} style={{ '--lanes': laneCount } as CSSProperties}>
        <div className={styles.incoming}>
          <div className={styles.identity}>
            <span className={styles.mark}><Icon name="rail-mail" width="13" height="13" fill="none" stroke="currentColor" /></span>
            <span className={styles.text}><strong className={styles.name} title={incoming ? title(incoming) : project.name}>{incoming ? title(incoming) : project.name}</strong>
              <small className={styles.muted}>{incoming ? project.name : '项目'}</small></span>
            {incoming && <span className={styles.state}>{incoming.status === 'queued' ? '排队中' : '执行中'}</span>}
          </div>
          {description && description !== (incoming && title(incoming)) && <span className={styles.message} title={description}>{description}</span>}
          {!description && !incoming && <span className={styles.message}>目前没有排队或执行中的任务</span>}
          <span className={styles.foot}>{incoming?.workSource ? '来自对话' : '项目任务'}</span>
        </div>
        <div className={styles.routerRow}>
          <button type="button" className={styles.router} disabled={saving} onClick={() => onEdit('executor')} aria-label="编辑分派规则">
            <span className={styles.identity}><DotMark index={0} /><span className={styles.text}>
              <strong className={styles.name}>任务分派</strong><small className={styles.muted}>{executor ? '项目默认执行器' : 'Being'}</small></span></span>
            <span className={styles.message} title={selected}>{selected}</span>
            <span className={styles.meter} title={`已连接的执行器：${available.length} / ${agents.length}`}><i style={{ '--share': agents.length ? available.length / agents.length : 0 } as CSSProperties} /><small>{available.length} 个可用</small></span>
            <span className={styles.foot}>↳&nbsp; {project.name}</span>
          </button>
          <button type="button" className={styles.review} onClick={() => onEdit('reviewer')} disabled={saving} title="编辑交付后的审核方式">
            {reviewer || '人工审核'}
          </button>
        </div>
        {lanes.size > 0 && <div className={styles.lanes}>{[...lanes.values()].map((agent, index) => {
          const runs = active.filter(task => (task.executor || 'internal') === agent.id);
          const queued = runs.filter(task => task.status === 'queued');
          const running = runs.find(task => task.status === 'running');
          const selectable = agent.available && agent.canExecute !== false;
          const sample = running || queued[0];
          return <section className={styles.lane} key={agent.id} aria-label={agent.name}>
            <button type="button" className={styles.agent} disabled={saving || !selectable} onClick={() => onChoose(agent.id)}
              aria-label={`选择 ${agent.name} 执行`} aria-pressed={executor === agent.id}>
              <span className={styles.identity}><DotMark index={1 + index % 3} /><span className={styles.text}>
                <strong className={styles.name} title={agent.name}>{agent.name}</strong>
                <small className={styles.muted}>{executor === agent.id ? '项目默认' : selectable ? '可用执行器' : '当前不可用'}</small>
              </span><span className={styles.badge}><Icon name={executor === agent.id ? 'check-16' : 'lucide-circle-dashed'} width="10" height="10" /></span></span>
              <span className={styles.message}>{running ? '正在执行任务' : queued.length ? '等待执行' : '暂无执行中的任务'}</span>
              <span className={styles.meter}><i style={{ '--share': queue.length ? queued.length / queue.length : 0 } as CSSProperties} /><small>{queued.length} 项排队</small></span>
              <span className={styles.foot} title={sample && title(sample)}>↳&nbsp; {sample ? title(sample) : '暂无任务'}</span>
            </button>
            <div className={styles.queue}>
              <div className={styles.queueHeading}><span className={styles.queueLabel}>任务队列</span><span className={styles.number}>{queued.length}</span></div>
              {queued.length ? <ul className={styles.tickets} aria-label={`${agent.name}的任务队列`}>{queued.map(task =>
                <li className={styles.ticket} key={task.id}><span className={styles.ticketTitle}>{title(task)}</span>
                  <span className={styles.muted}>{task.workSource ? '来自对话' : project.name}</span>
                  {byRun.get(task.id)?.labels.map(label => <span className={styles.tag} key={label}>{label}</span>)}
                </li>)}</ul> : <span className={styles.empty}>暂无排队任务</span>}
            </div>
          </section>;
        })}</div>}
      </div>
    </div>
  </div>;
}
