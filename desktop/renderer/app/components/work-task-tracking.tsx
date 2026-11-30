import { useId } from 'react';
import { workStages, type WorkItem } from '../../../shared/work';
import type { SceneTask } from '../../../shared/types';
import { workStatus } from '../models/work';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkStageMark } from './work-stage-mark';
import styles from './work.module.scss';

type Relation = { from: string; to: string; kind: 'parent' | 'children_done' | 'task_done' };
const nodeWidth = 196;
const columnStep = 260;
const rowStep = 80;
const inset = 18;

export function WorkTaskTracking({ items, scope, sessions, openItem, openSession }: {
  items: WorkItem[];
  scope: WorkItem[];
  sessions: { id: string; title: string; executor: string; stage: WorkItem['stage']; status: SceneTask['status'] }[];
  openItem: (item: WorkItem) => void;
  openSession: (id: string) => void;
}) {
  const arrow = useId();
  const byId = new Map(scope.map(item => [item.id, item]));
  const matches = new Set(items.map(item => item.id));
  const relations: Relation[] = [];
  for (const item of scope) {
    if (byId.has(item.parentId) && (matches.has(item.id) || matches.has(item.parentId))) {
      relations.push({ from: item.parentId, to: item.id, kind: 'parent' });
      if (byId.get(item.parentId)?.wakeup?.kind === 'children_done')
        relations.push({ from: item.id, to: item.parentId, kind: 'children_done' });
    }
    if (item.wakeup?.kind === 'task_done' && byId.has(item.wakeup.itemId) && (matches.has(item.id) || matches.has(item.wakeup.itemId)))
      relations.push({ from: item.wakeup.itemId, to: item.id, kind: 'task_done' });
  }
  const neighbors = new Map<string, Relation[]>();
  const incoming = new Map<string, number>();
  const levels = new Map<string, number>();
  for (const relation of relations) {
    for (const id of [relation.from, relation.to])
      neighbors.set(id, [...(neighbors.get(id) || []), relation]);
    if (relation.kind === 'children_done') continue;
    incoming.set(relation.to, (incoming.get(relation.to) || 0) + 1);
  }
  const context = scope.filter(item => neighbors.has(item.id) && !matches.has(item.id));
  const related = [...items.filter(item => neighbors.has(item.id)), ...context];
  const queue = related.filter(item => !incoming.has(item.id)).map(item => item.id);
  for (const id of queue) {
    for (const relation of neighbors.get(id) || []) {
      if (relation.from !== id || relation.kind === 'children_done') continue;
      levels.set(relation.to, Math.max(levels.get(relation.to) || 0, (levels.get(id) || 0) + 1));
      const remaining = incoming.get(relation.to)! - 1;
      incoming.set(relation.to, remaining);
      if (!remaining) queue.push(relation.to);
    }
  }

  const columns = new Map<number, number>();
  const nodes = related.map(item => {
    const column = levels.get(item.id) || 0;
    const row = columns.get(column) || 0;
    columns.set(column, row + 1);
    return { item, x: column * columnStep + inset, y: row * rowStep + inset };
  });
  const positions = new Map(nodes.map(node => [node.item.id, node]));
  const independent = items.filter(item => !neighbors.has(item.id));

  return <section className={styles.tracking} aria-label="任务跟踪">
    <header className={styles.trackingHeader}>
      <h2>任务跟踪</h2>
      {!!relations.length && <ul className={styles.trackingLegend}>
        <li>父子任务</li><li data-kind="trigger">完成后触发</li>
        {!!context.length && <li data-kind="context">关联任务</li>}
      </ul>}
    </header>
    {!items.length && !sessions.length && <p className={styles.hint}>暂无符合条件的任务。</p>}
    {!!items.length && !relations.length && <p className={styles.hint}>当前视图没有任务关联。可在任务中设置父任务或自动唤醒。</p>}
    {!!nodes.length && <div className={styles.trackingScroll} role="region" aria-label="任务关系图" tabIndex={0}>
      <div className={styles.trackingCanvas} style={{ width: Math.max(...nodes.map(node => node.x)) + nodeWidth + 42, height: Math.max(...columns.values()) * rowStep + 16 }}>
        <svg className={styles.trackingEdges} aria-hidden="true" width="100%" height="100%">
          <defs>
            <marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M1 1 7 4 1 7" fill="none" stroke="context-stroke" />
            </marker>
          </defs>
          {relations.map(({ from, to, kind }) => {
            const start = positions.get(from)!;
            const end = positions.get(to)!;
            const sameColumn = start.x === end.x;
            const forward = start.x < end.x;
            const x1 = start.x + (forward || sameColumn ? nodeWidth : 0);
            const x2 = end.x + (forward ? 0 : nodeWidth);
            const y1 = start.y + (kind === 'parent' ? 22 : 39);
            const y2 = end.y + (kind === 'parent' ? 22 : 39);
            const bend = sameColumn ? x1 + (kind === 'parent' ? 16 : 28) : (x1 + x2) / 2;
            const track = Math.max(start.y, end.y) + 70;
            const step = forward ? 20 : -20;
            const path = Math.abs(start.x - end.x) > columnStep
              ? `M${x1} ${y1}H${x1 + step}V${track}H${x2 - step}V${y2}H${x2}`
              : `M${x1} ${y1}C${bend} ${y1} ${bend} ${y2} ${x2} ${y2}`;
            return <path key={`${kind}:${from}:${to}`} data-kind={kind === 'parent' ? 'parent' : 'trigger'} d={path}
              markerEnd={`url(#${arrow})`} />;
          })}
        </svg>
        {nodes.map(({ item, x, y }) => <button key={item.id} type="button" className={styles.trackingNode}
          data-stage={item.stage} data-context={matches.has(item.id) ? undefined : 'true'} style={{ insetInlineStart: x, top: y, width: nodeWidth }} onClick={() => openItem(item)}
          onFocus={event => {
            if (event.currentTarget.matches(':focus-visible')) event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }}>
          <span className={styles.trackingTitle}><WorkExecutorMark executor={item.executor} /><strong title={item.title}>{item.title}</strong></span>
          <span className={styles.trackingState}><WorkStageMark stage={item.stage} />{workStages[item.stage]}
            {item.wakeup?.kind === 'children_done' && <small className={styles.trackingTrigger} title="全部子任务完成后触发">全部子任务</small>}
          </span>
          <span className={styles.srOnly}>{!matches.has(item.id) && '关联任务，'}{neighbors.get(item.id)?.map(({ from, to, kind }) => from === item.id
            ? `${kind === 'parent' ? '子任务' : kind === 'children_done' ? '参与触发' : '完成后触发'} ${byId.get(to)?.title}`
            : `${kind === 'parent' ? '父任务' : '等待完成'} ${byId.get(from)?.title}`).join('，')}</span>
        </button>)}
      </div>
    </div>}
    {!!(independent.length || sessions.length) && <>
      <h3>独立任务与会话 <small>{independent.length + sessions.length}</small></h3>
      <ul className={styles.trackingList}>
        {independent.map(item => <li key={item.id}><button type="button" data-stage={item.stage} onClick={() => openItem(item)}>
          <span className={styles.trackingTitle}><WorkExecutorMark executor={item.executor} /><strong title={item.title}>{item.title}</strong></span>
          <span className={styles.trackingState}><WorkStageMark stage={item.stage} />{workStages[item.stage]}</span>
        </button></li>)}
        {sessions.map(session => <li key={session.id}><button type="button" data-stage={session.stage} onClick={() => openSession(session.id)}>
          <span className={styles.trackingTitle}><WorkExecutorMark executor={session.executor} /><strong title={session.title}>{session.title}</strong></span>
          <span className={styles.trackingState}><WorkStageMark stage={session.stage} />{workStatus[session.status]}</span>
        </button></li>)}
      </ul>
    </>}
  </section>;
}
