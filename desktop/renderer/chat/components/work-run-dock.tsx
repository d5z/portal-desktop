import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import { useId, useLayoutEffect, useRef, useState, type ToggleEvent } from 'react';
import { animate } from 'motion/mini';
import { workCompletion, type WorkStage } from '../../../shared/work/domain';
import { workSessionStages } from '../../../shared/work/view';
import type {
  WorkSceneProgress,
  WorkSplitView,
  WorkTaskOverview,
} from '../../../shared/work/split';
import { WorkStageMark } from '../../shared/components/work-stage-mark';
import { Icon, type IconName } from '../../shared/icons/icon';
import { markdownText } from '../../shared/components/markdown';
import { cleanContent } from '../../shared/lib/clean-content';
import { openWorkQuestion, workTaskProgress, type WorkProgressRow } from '../models/work-progress';
import styles from './work-run-dock.module.scss';

const focusOrder = {
  blocked: 7,
  delivery_failed: 6,
  review: 5,
  in_progress: 4,
  todo: 3,
  backlog: 2,
  done: 1,
  cancelled: 0,
} as const;
const rowOrder = { attention: 0, running: 1, waiting: 2, done: 3, cancelled: 4 } as const;
type Phase = keyof typeof rowOrder;
type DockRow = {
  id: string;
  title: string;
  status: string;
  phase: Phase;
  detail?: string;
  icon?: IconName;
  stage?: WorkStage;
  session?: boolean;
  action?: string;
  delivery?: boolean;
};

function taskRow(task: WorkTaskOverview, activity?: WorkProgressRow): DockRow {
  const { id, title, stage, result } = task;
  if (id.startsWith('goal_'))
    return {
      id,
      title,
      phase: stage === 'done' ? 'done' : 'waiting',
      status: stage === 'done' ? t('closed') : t('created'),
      icon: 'rail-goal',
    };
  const { status, signal, detail, action } = activity ?? workTaskProgress(task);
  const phase =
    stage === 'done' || stage === 'cancelled'
      ? stage
      : signal === 'attention' || signal === 'running'
        ? signal
        : 'waiting';
  const failure = phase === 'attention' && result && workSessionStages[result.status] === 'blocked';
  return {
    id,
    title,
    status,
    phase,
    stage,
    action,
    delivery: stage === 'done' && result?.status === 'done',
    icon:
      phase !== 'attention'
        ? undefined
        : openWorkQuestion(task)
          ? 'lucide-message-circle-question-mark'
          : stage === 'review'
            ? 'chat-file'
            : 'chat-error',
    detail: detail || (failure ? markdownText(cleanContent(result.summary)).trim() : undefined),
  };
}

// Position belongs to the client, while dismissal belongs to the individual card.
const positionKey = 'beings:work-run-dock-position';

function placeDock(node: HTMLElement, x: number, y: number) {
  node.style.setProperty('--dock-x', `${x * 100}%`);
  node.style.setProperty('--dock-y', `${y * 100}%`);
  node.style.setProperty('--dock-side', y > 0.5 ? 'block-start' : 'block-end');
}

// Measure once per gesture. Percentages keep the trigger inside a resized chat pane.
function dockMovement(node: HTMLElement) {
  const area = node.parentElement!.getBoundingClientRect();
  const start = node.getBoundingClientRect();
  const width = Math.max(1, area.width - start.width);
  const height = Math.max(1, area.height - start.height);
  return (dx: number, dy: number) => {
    const x = Math.max(0, Math.min(1, (start.left - area.left + dx) / width));
    const y = Math.max(0, Math.min(1, (start.top - area.top + dy) / height));
    placeDock(node, x, y);
    return `${x},${y}`;
  };
}

export function WorkRunDock({
  contextId,
  messageId,
  stepIds,
  record,
  cardKey,
  progress,
  activityRows,
  unavailable,
  refresh,
  open,
  intervene,
  discuss,
}: {
  activityRows: WorkProgressRow[];
  unavailable?: boolean;
  refresh: () => void;
  discuss: (title: string, id: string) => void;
  contextId: string;
  messageId?: string;
  stepIds?: string[];
  record?: WorkSplitView;
  cardKey: string;
  progress: WorkSceneProgress;
  open: (id: string) => void;
  intervene: (id: string) => void;
}) {
  const closeKey = 'beings:closed-work-card:' + cardKey;
  const [closedEntries, setClosedEntries] = useState(
    () =>
      new Set<string>([
        ...(localStorage.getItem(closeKey)?.split('\n') || []),
        ...JSON.parse(sessionStorage.getItem('beings:dismissed-work-card:' + cardKey) || '[]'),
      ]),
  );
  const dock = useRef<HTMLElement>(null);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    move: ReturnType<typeof dockMovement>;
  } | null>(null);
  const draggedTo = useRef<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const secondaryActions = useRef<HTMLDetailsElement>(null);
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const linked = new Set(
    record ? record.targets.map((row) => row.id) : [contextId, ...(stepIds || [])],
  );
  const goal = progress.targets.find((row) => linked.has(row.id) && row.id.startsWith('goal_'));
  const targets = progress.targets.filter(
    (row) =>
      linked.has(row.id) || (!!goal && (row.goalId === goal.id || row.goalIds?.includes(goal.id))),
  );
  const activeTasks = activityRows.flatMap((row) => (row.task ? [row.task] : []));
  const independent = activityRows.filter((row) => !row.task);
  const steps = (activeTasks.length ? activeTasks : targets).filter(
    (row) => row.id.startsWith('work_') && (!stepIds || stepIds.includes(row.id)),
  );
  const pendingSteps = steps.some((row) => row.stage !== 'done' && row.stage !== 'cancelled');
  const task =
    goal?.stage === 'done' && !pendingSteps
      ? goal
      : steps.reduce<typeof goal>((current, next) => {
          const pendingAnswer = openWorkQuestion(next);
          const currentAnswer = current && openWorkQuestion(current);
          if (current && !!pendingAnswer !== !!currentAnswer) return pendingAnswer ? next : current;
          if (current && focusOrder[current.stage] !== focusOrder[next.stage])
            return focusOrder[next.stage] > focusOrder[current.stage] ? next : current;
          const at = Math.max(next.history?.at(-1)?.at || 0, next.result?.at || 0);
          const last = Math.max(current?.history?.at(-1)?.at || 0, current?.result?.at || 0);
          return !current || at > last ? next : current;
        }, undefined) || goal;
  const activityById = new Map(activityRows.map((row) => [row.id, row]));
  const taskRows = (steps.length ? steps : task ? [task] : []).map((entry) =>
    taskRow(entry, activityById.get(entry.id)),
  );
  const entryIds = [...taskRows.map((row) => row.id), ...independent.map((row) => row.id)];
  const finished =
    taskRows.every((row) => row.phase === 'done' || row.phase === 'cancelled') &&
    independent.every((row) => row.signal === 'finished');
  const hidden =
    finished || closedEntries.has('1') || entryIds.every((id) => closedEntries.has(id));
  const run = task?.stage === 'in_progress' ? task.execution?.runId : undefined;
  const taskId = task?.id,
    planTitle = record?.title;
  const previousRun = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (hidden || !dock.current) return;
    const saved = localStorage.getItem(positionKey);
    if (!saved) return;
    const [x, y] = saved.split(',').map(Number);
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) placeDock(dock.current, x, y);
  }, [hidden]);
  useLayoutEffect(() => {
    if (!run || previousRun.current === run) return;
    previousRun.current = run;
    if (hidden || !taskId || !dock.current) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dest = dock.current.getBoundingClientRect();
    const links = document.querySelectorAll(
      '#messages .message.being [data-work-task="' + CSS.escape(taskId) + '"]',
    );
    const confirmation =
      planTitle &&
      Array.from(document.querySelectorAll<HTMLElement>('#messages [data-work-confirmation]'))
        .reverse()
        .find((el) => el.dataset.workPlanTitle === planTitle);
    const anchors = Array.from(links).reverse();
    if (confirmation) anchors.push(confirmation);
    const request =
      messageId &&
      document.querySelector(
        '#messages [data-message-id="' + CSS.escape(messageId) + '"] .message-bubble-body',
      );
    if (request) anchors.push(request);
    const origin = anchors
      .map((el) => el.getBoundingClientRect())
      .find((rect) => rect.width && rect.height && rect.top >= 0 && rect.bottom <= innerHeight);
    const dx = origin ? origin.x + origin.width / 2 - dest.x - dest.width / 2 : 0;
    const dy = origin ? origin.y + origin.height / 2 - dest.y - dest.height / 2 : 8;
    const animation = animate(
      dock.current,
      {
        transform: [
          'translate(' + dx + 'px, ' + dy + 'px) scale(' + (origin ? 0.7 : 0.98) + ')',
          'translate(0, 0) scale(1)',
        ],
        opacity: [0.45, 1],
      },
      { duration: origin ? 0.38 : 0.16, ease: [0.2, 0.8, 0.2, 1] },
    );
    return () => animation.cancel();
  }, [hidden, taskId, run, planTitle, messageId]);
  useLayoutEffect(() => {
    if (hidden) setExpanded(false);
  }, [hidden]);
  if (hidden) return null;

  const completion = workCompletion(steps);
  const taskAttention = taskRows.filter(
    (row) => row.phase === 'attention' && row.id.startsWith('work_'),
  );
  const taskRunning = taskRows.filter((row) => row.phase === 'running');
  const taskWaiting = taskRows.filter(
    (row) => row.phase === 'waiting' && row.id.startsWith('work_'),
  );
  const sessionAttention = independent.some((row) => row.signal === 'attention');
  const sessionRunning = independent.some((row) => row.runStatus === 'running');
  const sessionQueued = independent.some((row) => row.runStatus === 'queued');
  const headline: { text: string; icon?: IconName; stage?: WorkStage; attention?: boolean } =
    taskAttention.length
      ? {
          text: t('needAttention', { count: taskAttention.length }),
          icon: taskAttention.every((row) => row.icon === 'lucide-message-circle-question-mark')
            ? 'lucide-message-circle-question-mark'
            : 'chat-error',
          stage:
            taskAttention.find((row) => row.stage === 'blocked')?.stage ?? taskAttention[0].stage,
          attention: true,
        }
      : sessionAttention
        ? { text: t('runError'), icon: 'terminal', attention: true }
        : taskRunning.length
          ? { text: t('inProgressCount', { count: taskRunning.length }), stage: 'in_progress' }
          : sessionRunning
            ? { text: t('runInProgress'), icon: 'terminal' }
            : taskWaiting.length
              ? {
                  text: t(
                    taskWaiting.every((row) => row.stage === 'todo' || row.stage === 'backlog')
                      ? 'toDo'
                      : 'unfinished',
                    { count: taskWaiting.length },
                  ),
                  stage: 'todo',
                }
              : sessionQueued
                ? { text: t('runQueued'), icon: 'terminal' }
                : independent.length
                  ? { text: t('runStatusUnconfirmed'), icon: 'terminal' }
                  : completion.completed
                    ? {
                        text: t('tasksCompleted', { count: completion.completed }),
                        icon: 'chat-check',
                      }
                    : { text: t('goalCreated'), icon: 'rail-goal' };
  const rows = [
    ...taskRows,
    ...independent.map((row): DockRow => ({
      id: row.id,
      title: row.title,
      status: row.status,
      icon: 'terminal',
      session: true,
      phase:
        row.signal === 'attention'
          ? 'attention'
          : row.runStatus === 'running'
            ? 'running'
            : row.signal === 'finished'
              ? 'done'
              : 'waiting',
      detail: row.signal === 'attention' ? row.detail : undefined,
    })),
  ].sort((a, b) => rowOrder[a.phase] - rowOrder[b.phase]);
  const attentionRows = rows.filter((row) => row.phase === 'attention');
  const ordinary = rows.filter((row) => row.phase !== 'attention');
  const scope = goal || task;
  const openScope = scope?.id || (ordinary[0] ?? attentionRows[0])?.id;
  const handlePanelToggle = (event: ToggleEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const visible = event.newState === 'open';
    setExpanded(visible);
    if (!visible && secondaryActions.current) secondaryActions.current.open = false;
  };
  const closePanel = () => {
    panel.current?.hidePopover();
    trigger.current?.focus({ preventScroll: true });
  };
  const hideProgress = () => {
    const dismissed = new Set([...closedEntries, ...entryIds]);
    localStorage.setItem(closeKey, [...dismissed].join('\n'));
    panel.current?.hidePopover();
    setClosedEntries(dismissed);
    document.getElementById('messages')?.focus({ preventScroll: true });
  };
  const navigate = (id: string, action: (id: string) => void) => {
    panel.current?.hidePopover();
    action(id);
  };
  const renderRow = (row: DockRow) => (
    <article
      key={row.id}
      className={styles.row}
      data-phase={row.phase}
      data-task-id={row.session ? undefined : row.id}
      data-session={row.session || undefined}
    >
      <span className={styles.mark} aria-hidden="true">
        {row.icon ? (
          <Icon
            name={row.icon}
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
          />
        ) : row.phase === 'done' ? (
          <Icon name="chat-check" width="14" height="14" />
        ) : (
          row.stage && <WorkStageMark stage={row.stage} />
        )}
      </span>
      <button
        className={styles.task}
        type="button"
        title={row.title}
        aria-label={row.session ? row.title : t('openWorkTitle', { title: row.title })}
        onClick={() => navigate(row.id, open)}
      >
        <span className={styles.title}>{row.title}</span>
        {row.detail && (
          <small className={styles.explanation} title={row.detail}>
            {row.detail}
          </small>
        )}
      </button>
      <span
        className={row.phase === 'done' ? styles.srOnly : styles.status}
        role="status"
        aria-live="off"
      >
        {row.status}
      </span>
      {row.action && (
        <button
          className={styles.rowAction}
          type="button"
          title={row.action}
          aria-label={row.action}
          onClick={() => navigate(row.id, intervene)}
        >
          <Icon name={row.delivery ? 'chat-file' : 'chat-chevron-right'} width="14" height="14" />
        </button>
      )}
    </article>
  );

  return (
    <div className={styles.track}>
      <aside ref={dock} className={styles.dock} aria-label={t('tasksInProgress')}>
        <button
          ref={trigger}
          className={styles.trigger}
          type="button"
          popoverTarget={panelId}
          aria-controls={panelId}
          aria-haspopup="dialog"
          aria-expanded={expanded}
          aria-label={t('progressLabel', { status: headline.text })}
          aria-description={t('moveTaskProgress')}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            draggedTo.current = null;
            drag.current = {
              id: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              move: dockMovement(dock.current!),
            };
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (start?.id !== event.pointerId) return;
            const dx = event.clientX - start.x;
            const dy = event.clientY - start.y;
            if (!draggedTo.current && Math.hypot(dx, dy) < 5) return;
            draggedTo.current = start.move(dx, dy);
          }}
          onLostPointerCapture={(event) => {
            if (drag.current?.id !== event.pointerId) return;
            drag.current = null;
            if (draggedTo.current) localStorage.setItem(positionKey, draggedTo.current);
          }}
          onClick={(event) => {
            if (draggedTo.current && event.detail > 0) event.preventDefault();
          }}
          onKeyDown={(event) => {
            const dx = event.key === 'ArrowLeft' ? -24 : event.key === 'ArrowRight' ? 24 : 0;
            const dy = event.key === 'ArrowUp' ? -24 : event.key === 'ArrowDown' ? 24 : 0;
            if (!dx && !dy) return;
            event.preventDefault();
            localStorage.setItem(positionKey, dockMovement(dock.current!)(dx, dy));
          }}
        >
          <span
            className={styles.headlineMark}
            aria-hidden="true"
            data-attention={headline.attention || undefined}
          >
            {headline.icon ? (
              <Icon
                name={headline.icon}
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              />
            ) : (
              headline.stage && <WorkStageMark stage={headline.stage} />
            )}
          </span>
          <span
            data-stage={headline.stage}
            aria-live={expanded ? 'off' : 'polite'}
            aria-atomic="true"
          >
            {headline.text}
          </span>
          <Icon name="chat-chevron-down" width="12" height="12" />
        </button>
        <div
          id={panelId}
          ref={panel}
          popover="auto"
          role="dialog"
          aria-label={t('taskProgressDetails')}
          className={styles.panel}
          onToggle={handlePanelToggle}
        >
          <header>
            <strong>{t('taskProgress')}</strong>
            {completion.total > 1 && completion.denominator > 0 && (
              <span className={styles.completion} title={completion.label}>
                {completion.completed}/{completion.denominator} {commonText('completed')}
              </span>
            )}
            <button
              className={styles.iconButton}
              type="button"
              aria-label={t('closeFloatingWindow')}
              title={t('closeFloatingWindow')}
              onClick={closePanel}
            >
              <Icon name="chat-close" width="14" height="14" />
            </button>
          </header>
          {unavailable && (
            <p className={styles.syncStatus} role="status">
              {t('showingLastConfirmedProgress')}{' '}
              <button type="button" onClick={refresh}>
                {t('checkAgain')}
              </button>
            </p>
          )}
          <div className={styles.contents}>
            {!!attentionRows.length && (
              <section aria-label={t('needsYourAttention')}>
                <h3>
                  {t('yourTurn')} {attentionRows.length}
                </h3>
                {attentionRows.map(renderRow)}
              </section>
            )}
            {!!ordinary.length && (
              <section aria-label={commonText('task')}>
                <h3>{commonText('task')}</h3>
                {ordinary.map(renderRow)}
              </section>
            )}
          </div>
          <footer className={styles.footer}>
            {openScope && (
              <button
                className={styles.openWork}
                type="button"
                onClick={() => navigate(openScope, open)}
              >
                {t('openInWork')} <Icon name="chat-external-link" width="12" height="12" />
              </button>
            )}
            <details className={styles.secondary} ref={secondaryActions}>
              <summary
                className={styles.iconButton}
                aria-label={t('moreActions')}
                title={t('moreActions')}
              >
                <Icon name="chat-more" width="16" height="16" />
              </summary>
              <div>
                {scope && (
                  <button
                    type="button"
                    onClick={() => navigate(scope.id, (id) => discuss(scope.title, id))}
                  >
                    {t('continueDiscussion')}
                  </button>
                )}
                {goal && (
                  <button type="button" onClick={() => navigate(goal.id, intervene)}>
                    {t('addGoalDetails')}
                  </button>
                )}
                <button type="button" onClick={hideProgress}>
                  {t('hideThisProgress')}
                </button>
              </div>
            </details>
          </footer>
        </div>
      </aside>
    </div>
  );
}
