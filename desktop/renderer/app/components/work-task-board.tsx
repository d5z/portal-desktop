import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import type { WorkProject } from '../../../shared/types';
import { workTaskWait, workPriorities, workStages, workTaskOwner, type WorkItem, type WorkStage } from '../../../shared/work';
import { Icon } from '../../shared/icons/icon';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkStageMark } from './work-stage-mark';
import styles from './work-task-board.module.scss';

const stages = Object.keys(workStages) as WorkStage[];

export function WorkTaskBoard({ rows, allItems = rows, projects, showProject, stageFilter, open, menu, create, move, busy }: {
  rows: WorkItem[]; allItems?: WorkItem[]; projects: WorkProject[]; showProject: boolean; stageFilter?: WorkStage;
  open: (row: WorkItem) => void;
  menu?: (row: WorkItem) => Pick<ComponentProps<'button'>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;
  create?: (stage: WorkStage) => void; move: (row: WorkItem, stage: WorkStage) => Promise<void>; busy: boolean;
}) {
  const [dragging, setDragging] = useState<WorkItem>();
  const [over, setOver] = useState<WorkStage>();
  const board = useRef<HTMLDivElement>(null);
  const positioned = useRef(false);
  useLayoutEffect(() => {
    const canvas = board.current;
    if (!canvas || positioned.current) return;
    const first = canvas.querySelector('section:has([data-work-item])');
    if (!first) return;
    const lane = first.getBoundingClientRect();
    const viewport = canvas.getBoundingClientRect();
    if (lane.right > viewport.right) canvas.scrollLeft += lane.left - viewport.left;
    positioned.current = true;
  }, [rows, stageFilter]);
  const projectById = new Map(projects.map(project => [project.id, project]));
  return <div ref={board} data-work-board="" className={styles.canvas} role="region" aria-label="任务看板" tabIndex={0}>
    {(stageFilter ? [stageFilter] : stages).map(stage => {
      const cards = rows.filter(row => row.stage === stage);
      return <section key={stage} className={styles.lane} aria-label={workStages[stage]} data-board-lane={stage}
        data-over={over === stage && !!dragging || undefined}
        onDragOver={event => {
          if (!dragging || busy || dragging.stage === stage) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          setOver(stage);
        }}
        onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(undefined); }}
        onDrop={event => {
          if (!dragging || busy || dragging.stage === stage) return;
          event.preventDefault();
          setDragging(undefined);
          setOver(undefined);
          void move(dragging, stage);
        }}>
        <header><WorkStageMark stage={stage} /><h3>{workStages[stage]}</h3><small>{cards.length}</small>
          {create && <button type="button" aria-label={`在「${workStages[stage]}」列新建任务`} title={`新建${workStages[stage]}任务`} onClick={() => create(stage)}>
            <Icon name="chat-plus" width="15" height="15" /></button>}
        </header>
        <ul>{cards.map(row => {
          const editable = row.id.startsWith('work_');
          const project = projectById.get(row.projectId);
          const projectName = showProject && (project?.name || (row.projectId ? '未同步项目' : '未分配项目'));
          const { worker, review, executor } = workTaskOwner(row, project?.rules);
          const wait = workTaskWait(row, allItems);
          const excerpt = wait || row.description;
          return <li key={row.id} className={styles.card} draggable={editable && !busy} data-dragging={dragging?.id === row.id || undefined}
            onDragStart={!editable || busy ? undefined : event => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-work-item', row.id);
              setDragging(row);
            }}
            onDragEnd={() => { setDragging(undefined); setOver(undefined); }}>
            <button type="button" data-work-item={row.id} {...menu?.(row)} aria-label={row.title} title={row.title} onClick={() => open(row)}>
              <strong>{row.title}</strong>
              {excerpt && <span className={styles.excerpt} data-wait={wait ? true : undefined} title={excerpt}>{excerpt}</span>}
              {projectName && <span className={styles.project}><Icon name="lucide-folder" width="14" height="14" /><span title={projectName}>{projectName}</span></span>}
              {(worker || review || row.priority !== 'none' || row.dueDate || row.assignee || row.labels.length > 0) && <span className={styles.meta}>
                {worker && <WorkExecutorMark executor={worker} showName />}
                {review && <span>{executor ? <>审核 · <WorkExecutorMark executor={executor} showName /></> : '人工验收'}</span>}
                {row.priority !== 'none' && <span>{workPriorities[row.priority]}优先级</span>}
                {row.dueDate && <time dateTime={row.dueDate}>{row.dueDate} 截止</time>}
                {row.assignee && <span>{row.assignee.display || row.assignee.townId}</span>}
                {row.labels.map(label => <span key={label} className={styles.tag}>{label}</span>)}
              </span>}
            </button>
            {editable && <label className={styles.move} title="移动到其他状态">
              <Icon name="chat-chevron-down" width="14" height="14" />
              <select aria-label={`移动「${row.title}」到其他状态`} value={row.stage} disabled={busy}
                onChange={async event => {
                  const next = event.target.value as WorkStage;
                  await move(row, next);
                  if (document.activeElement === document.body) {
                    const card = board.current?.querySelector<HTMLButtonElement>(`[data-work-item="${CSS.escape(row.id)}"]`);
                    (card || board.current)?.focus();
                  }
                }}>
                {stages.map(value => <option key={value} value={value}>{workStages[value]}</option>)}
              </select>
            </label>}
          </li>;
        })}</ul>
      </section>;
    })}
  </div>;
}
