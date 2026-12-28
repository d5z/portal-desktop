import { t } from '../../locales/work';
import { useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { SceneTask } from '../../../shared/subagent/tasks';
import StatusMark from '../../shared/components/react-bits/status-mark/StatusMark';
import {
  workItemSignal,
  workStages,
  type workCompletion,
  type WorkAttentionEntry,
  type WorkItem,
  type WorkStage,
} from '../../../shared/work/domain';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import { workStatus } from '../../../shared/work/view';
import type { WorkModel } from '../models/work';
import { canMoveTaskStage, showTaskField, type TaskDisplay } from '../models/task-view';
import { WorkExecutorMark } from '../sessions/executor-mark';
import { WorkButton, WorkIconButton } from '../components/controls';
import { WorkFieldPicker } from '../components/picker';
import { WorkTaskProperties, type TaskPropertyColumns } from '../components/object-properties';
import { WorkCompletion, WorkRunStatusIcon, WorkStageMark } from './stage-mark';
import styles from './task-row.module.scss';

export type WorkTaskMenuAction = { label: string; icon: WorkIconName; run: () => void };
export type WorkTaskMenu = (item: WorkItem, actions?: WorkTaskMenuAction[]) => WorkTaskMenuProps;
export type WorkTaskMenuProps = Pick<
  ComponentProps<'button'>,
  'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'
>;

export const workStageChoices = (Object.keys(workStages) as WorkStage[]).map((value) => ({
  value,
  get label() {
    return workStages[value];
  },
  icon: <WorkStageMark stage={value} />,
  danger: value === 'cancelled',
}));
export function taskStageChoices(
  item: Pick<WorkItem, 'stage' | 'stageLocked'>,
  awaitingReply = false,
  row = false,
) {
  const { stage } = item;
  const choices = workStageChoices.filter(
    ({ value }) => value === stage || ((!row || value !== 'done') && canMoveTaskStage(item, value)),
  );
  if (!awaitingReply) return choices;
  return choices.map((choice) =>
    choice.value === stage
      ? {
          ...choice,
          label: t('awaitingReply'),
          icon: <WorkIcon name="question" width="14" height="14" />,
        }
      : choice,
  );
}

export function WorkTaskAssignment({
  work,
  item,
  sceneId,
  compact,
  reportError,
  fallback,
}: {
  work: WorkModel;
  item: WorkItem;
  sceneId: string;
  compact?: boolean;
  reportError: (error: unknown) => void;
  fallback?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const project = work.projects.find((row) => row.id === item.projectId);
  const inherited = item.wakeup?.executor || project?.rules?.executor;
  const executor = item.executor || inherited || '';
  const agent = work.agents.find((row) => row.id === executor);
  const issue = !work.canExecute(executor)
    ? t('executorUnavailableHint')
    : !sceneId
      ? t('openAConversationFirst')
      : item.isolated && !project?.directory
        ? t('worktreeFolderHint')
        : '';
  const start = async () => {
    setBusy(true);
    try {
      await work.items.startItem(item, sceneId, executor);
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className={styles.assignment}
      data-compact={compact}
      data-unassigned={!executor || undefined}
    >
      <WorkFieldPicker
        label={t('assignExecutor')}
        compact={compact}
        iconOnly={compact}
        disabled={busy}
        value={item.executor}
        options={[
          {
            value: '',
            label: inherited
              ? (work.agents.find((row) => row.id === inherited)?.name || inherited) +
                (item.wakeup?.executor ? t('startupRuleSuffix') : t('defaultOption'))
              : t('chooseExecutor'),
          },
          ...work.executorChoices.map((row) => ({
            value: row.id,
            label: row.name,
            icon: <WorkExecutorMark executor={row.id} />,
          })),
        ]}
        onChange={async (executor) => {
          setBusy(true);
          try {
            await work.items.updateTaskFields(item, { executor });
          } finally {
            setBusy(false);
          }
        }}
      >
        <WorkExecutorMark executor={executor} />
      </WorkFieldPicker>
      {executor ? (
        compact ? (
          <WorkIconButton
            icon="play"
            compact
            label={t('startTitle', { title: item.title })}
            title={issue || t('startWithValue', { value: agent?.name || executor })}
            disabled={!!issue || busy}
            onClick={start}
          />
        ) : (
          <WorkButton
            icon="play"
            variant="primary"
            disabled={!!issue || busy}
            disabledReason={issue}
            onClick={start}
          >
            {t('startNow')}
          </WorkButton>
        )
      ) : (
        fallback
      )}
      {!compact && executor && issue && <span role="status">{issue}</span>}
    </div>
  );
}

export function WorkTaskRow({
  item,
  work,
  sceneId,
  menu,
  open,
  attention,
  run,
  stageGrouped = false,
  display,
  columns,
  projectName,
  parentTitle,
  groupedLabel,
  childProgress,
  showChildren,
  active,
  children,
  reportError,
  card,
  collection,
  subtask,
  dragHandle,
  parentDrop,
  dropEdge,
  dragging,
  dropHandlers,
  selecting,
  checked,
  onCheck,
  nested,
}: {
  item: WorkItem;
  work: WorkModel;
  menu: WorkTaskMenuProps;
  open: () => void;
  sceneId: string;
  attention?: WorkAttentionEntry;
  run?: SceneTask;
  stageGrouped?: boolean;
  display?: TaskDisplay;
  selecting?: boolean;
  checked?: boolean;
  onCheck?: () => void;
  nested?: number;
  parentTitle?: string;
  projectName?: string;
  groupedLabel?: string;
  columns?: TaskPropertyColumns;
  children?: ReactNode;
  reportError: (error: unknown) => void;
  childProgress?: ReturnType<typeof workCompletion>;
  showChildren?: boolean;
  active?: boolean;
  card?: boolean;
  collection?: boolean;
  subtask?: boolean;
  dragHandle?: ReactNode;
  parentDrop?: ReactNode;
  dropEdge?: 'before' | 'after';
  dragging?: boolean;
  dropHandlers?: Pick<ComponentProps<'li'>, 'onDragOver' | 'onDragLeave' | 'onDrop'>;
}) {
  const titleId = useId();
  const titleButton = useRef<HTMLButtonElement>(null);
  const [completing, setCompleting] = useState(false);
  const editable = item.id.startsWith('work_');
  const closed = item.stage === 'done' || item.stage === 'cancelled';
  const taskSignal = workItemSignal(item, work.snapshot?.items ?? [], attention);
  const awaitingReply =
    taskSignal?.kind === 'question' &&
    (item.stage === 'blocked' ||
      (item.stage === 'in_progress' && item.activeRun?.check?.kind === 'input'));
  const queued = taskSignal?.kind === 'queued';
  const signal = !queued && taskSignal?.label;
  const signalDetail = taskSignal?.detail;
  const canComplete = !item.stageLocked && !closed && !taskSignal && !item.runIds.length;
  const stageGroupedCard = !!(collection && card && stageGrouped && editable);
  const currentRun = run?.status ?? item.executions?.at(-1)?.status;
  const showExecution = !display || showTaskField(display, 'execution', false);
  const duplicateRun =
    collection &&
    ((editable && item.stage === 'in_progress' && currentRun === 'running') ||
      (stageGrouped &&
        ((currentRun === 'done' && (closed || item.stage === 'review')) ||
          (currentRun === 'cancelled' && closed))));
  const shownRun = queued
    ? 'queued'
    : showExecution && !duplicateRun && !awaitingReply && (!closed || !editable)
      ? currentRun
      : undefined;
  const assign = editable &&
    sceneId &&
    !selecting &&
    !work.views.draft &&
    item.stage === 'todo' &&
    !item.runIds.length &&
    !taskSignal &&
    item.wakeup?.status !== 'armed' && (
      <WorkTaskAssignment
        compact
        work={work}
        item={item}
        sceneId={sceneId}
        reportError={reportError}
      />
    );
  const assignedExecutor =
    !assign &&
    showExecution &&
    (!card || display?.fields.execution === true) &&
    !closed &&
    !shownRun &&
    item.executor;
  const runLabel =
    shownRun && (editable ? t('runPrefix') : t('sessionPrefix')) + workStatus[shownRun];
  const canSetStage =
    editable && (!stageGrouped || (collection && !card)) && !closed && item.stage !== 'todo';
  const list = collection && !card;
  const stagePicker = canSetStage && (
    <WorkFieldPicker
      compact
      width={180}
      label={t('taskStage')}
      className={styles.property}
      value={item.stage}
      options={taskStageChoices(item, awaitingReply, true)}
      disabled={item.stageLocked}
      onChange={(stage) => work.moveItems([item.id], stage)}
    >
      {awaitingReply ? (
        <WorkIcon name="question" width="14" height="14" />
      ) : list && canComplete ? (
        <WorkIcon name="chevron-down" width="12" />
      ) : (
        <WorkStageMark stage={item.stage} />
      )}
    </WorkFieldPicker>
  );
  async function complete() {
    if (completing) return;
    const row = titleButton.current?.closest('li');
    const sibling = row?.nextElementSibling || row?.previousElementSibling;
    const next = sibling?.querySelector<HTMLButtonElement>('[data-work-item]');
    const group = row?.closest('section')?.querySelector<HTMLButtonElement>('h3 button');
    const action = document.activeElement;
    setCompleting(true);
    try {
      await work.moveItems([item.id], 'done');
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body && document.activeElement !== action) return;
        [titleButton.current, next, group]
          .find((button) => button?.offsetWidth)
          ?.focus({ preventScroll: true });
      });
    } catch (error) {
      reportError(error);
    } finally {
      setCompleting(false);
    }
  }

  const signalMark = signal &&
    !(awaitingReply && stagePicker && !subtask) &&
    (!stageGrouped || signal !== workStages[item.stage]) && (
      <span
        className={styles.judgment}
        data-signal={taskSignal?.kind}
        role="img"
        aria-label={signalDetail ? signal + ' · ' + signalDetail : signal}
        data-warm-tooltip={signalDetail || signal}
      >
        <span>{signal}</span>
      </span>
    );
  const execution = (shownRun || assignedExecutor) && (
    <>
      {shownRun && (
        <span
          className={styles.run}
          role="img"
          data-run-status={shownRun}
          aria-label={runLabel || undefined}
          data-warm-tooltip={runLabel || undefined}
        >
          {shownRun === 'running' ? (
            <StatusMark status="running" color="var(--work-running)" size={14} fillOpacity={0} />
          ) : (
            <WorkRunStatusIcon status={shownRun} />
          )}
          <span>{editable && shownRun === 'done' ? t('runComplete') : workStatus[shownRun]}</span>
        </span>
      )}
      {assignedExecutor && (
        <span className={styles.run}>
          <WorkExecutorMark executor={assignedExecutor} />
        </span>
      )}
    </>
  );
  const stageAction = canComplete && stagePicker;
  const leading = (signalMark || execution || (!list && (stageAction || assign))) && (
    <>
      {signalMark}
      {execution}
      {!list && assign}
      {!list && stageAction}
    </>
  );
  const properties = (
    <WorkTaskProperties
      compact
      item={item}
      work={work}
      display={display}
      columns={columns}
      projectName={projectName}
      parentTitle={parentTitle}
      groupedLabel={groupedLabel}
      layout={card ? undefined : 'row'}
      className={styles.properties}
      leading={leading}
      trailing={
        (collection || !card) &&
        showChildren &&
        !!childProgress?.denominator && (
          <span
            className={styles.childProgress}
            title={childProgress.label}
            aria-label={childProgress.label}
            role="img"
          >
            {childProgress.completed}/{childProgress.denominator}
          </span>
        )
      }
    />
  );
  const state = (
    <span className={styles.state}>
      {canSetStage && !canComplete ? (
        stagePicker
      ) : awaitingReply ? (
        <WorkIcon name="question" width="16" height="16" />
      ) : editable ? (
        <WorkCompletion
          stage={item.stage}
          className={styles.completion}
          label={canComplete ? t('markComplete') : workStages[item.stage]}
          hint={
            !closed && !canComplete
              ? t('completionHint', { value: workStages[item.stage] })
              : undefined
          }
          action={
            canComplete
              ? {
                  'aria-describedby': titleId,
                  'aria-disabled': completing || undefined,
                  onClick: () => void complete(),
                }
              : undefined
          }
        />
      ) : (
        <span
          className={styles.completion}
          role="img"
          aria-label={t('runSessions')}
          data-warm-tooltip={t('runSessions')}
        >
          <WorkIcon name="session" width="16" height="16" />
        </span>
      )}
    </span>
  );
  const title = (
    <button
      ref={titleButton}
      id={titleId}
      type="button"
      className={styles.title}
      data-work-item={item.id}
      aria-current={active || undefined}
      data-warm-tooltip={item.title}
      data-warm-tooltip-overflow=""
      {...menu}
      onClick={open}
    >
      {item.title}
    </button>
  );
  const more = (
    <button
      className={styles.more}
      type="button"
      data-warm-tooltip={t('moreTaskActions')}
      data-warm-tooltip-shortcut={menu['aria-keyshortcuts']?.split(' ')[0]}
      aria-label={t('moreTaskActions')}
      aria-describedby={titleId}
      {...menu}
      onClick={menu.onContextMenu}
    >
      <WorkIcon name="more" width={card || columns || subtask ? 14 : 16} />
    </button>
  );
  return (
    <li
      data-task-stage={item.stage}
      className={styles.entry}
      data-card={card || undefined}
      data-collection={!!columns || undefined}
      data-task-collection={collection || undefined}
      data-subtask={subtask || undefined}
      data-active={active || undefined}
      data-task-depth={nested || undefined}
      data-reorder={dropEdge}
      data-dragging={dragging || undefined}
      {...dropHandlers}
    >
      <div className={styles.row}>
        {dragHandle}
        {selecting && (
          <input
            className={styles.selection}
            type="checkbox"
            aria-label={t('selectTitle', { title: item.title })}
            checked={!!checked}
            disabled={!onCheck}
            onChange={onCheck}
          />
        )}
        {(!stageGroupedCard || canComplete) && state}
        {list ? (
          <div className={styles.titleCell}>
            {title}
            {stageAction}
            {assign}
          </div>
        ) : (
          title
        )}
        {card ? <div className={styles.cardDetails}>{properties}</div> : properties}
        {more}
      </div>
      {parentDrop}
      {children}
    </li>
  );
}
