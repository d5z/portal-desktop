import { CHAT_SCENE_ACTIVITY_LABELS } from '../../../shared/chat/activity';
import { timeoutProgress } from '../../../shared/work/view';
import { localized, listSeparator, localeTag } from '../../../shared/i18n';
import { t } from '../../locales/portal';
import { t as commonText } from '../../shared/locales/common';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { AppModel } from '../../app/models/app';
import {
  isActiveTaskStatus,
  sceneTaskCounts,
  type SceneTask,
  type SceneTaskSnapshot,
  type SubagentTaskDetail,
} from '../../../shared/subagent/tasks';
import { Icon } from '../../shared/icons/icon';
import { ActivityIcon } from '../../shared/icons/activity';
import { Markdown } from '../../shared/components/markdown';
import { DrawerPresence, WorkspaceDrawer } from '../../shared/components/workspace-drawer';
import { PanelResizeHandle, usePanelWidth } from '../../shared/components/panel-resize';
import styles from './tasks.module.scss';

const labels = localized((): Record<SceneTask['status'], string> => ({
  queued: t('queued'),
  running: t('running'),
  done: commonText('completed'),
  failed: t('failed'),
  cancelled: commonText('canceled'),
  interrupted: t('interrupted'),
  unknown: t('syncingStatus'),
  budget_exhausted: t('limitReached'),
  timeout: t('timedOut'),
}));

export function SubagentTasks({ app }: { app: AppModel }) {
  const [snapshot, setSnapshot] = useState<SceneTaskSnapshot>();
  const [details, setDetails] = useState<SubagentTaskDetail[]>([]);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const endpoint = app.snapshot?.settings.endpoint;
  const ids = app.subagentTaskIds;
  useEffect(() => {
    let disposed = false;
    const update = (next: SceneTaskSnapshot) => {
      if (!disposed && next.endpoint === endpoint) setSnapshot(next);
    };
    const stop = app.api.onSceneTasks?.(update);
    void app.api
      .sceneTasks?.()
      .then(update)
      .catch(() => {});
    return () => {
      disposed = true;
      stop?.();
    };
  }, [app, endpoint, app.snapshot?.settings.portalConfigPath, app.snapshot?.portal.pid]);
  useEffect(() => {
    if (!ids.length || !endpoint || app.view !== 'chat') return;
    let disposed = false;
    void app.api.subagentTaskDetails?.(endpoint, ids).then(
      (next) => {
        if (!disposed) {
          setDetails(next);
          setError('');
        }
      },
      () => {
        if (!disposed) setError(t('couldntLoadExecutionHistoryTryAgain'));
      },
    );
    return () => {
      disposed = true;
    };
  }, [app, app.view, endpoint, ids, snapshot, retry]);
  const tasks =
    snapshot && snapshot.endpoint === endpoint
      ? snapshot.tasks.filter((task) => ids.includes(task.id))
      : [];
  const open = ids.length > 0 && app.view === 'chat';
  return (
    <DrawerPresence open={open}>
      {open && (
        <SubagentTaskPanel
          initialSelectedId={app.subagentSelectedTaskId}
          tasks={tasks}
          details={details}
          error={error}
          onWork={(id) => app.openWork(id)}
          onRetry={() => setRetry((value) => value + 1)}
          onClose={app.closeSubagentTasks}
        />
      )}
    </DrawerPresence>
  );
}

export function SubagentTaskPanel({
  tasks,
  details,
  error,
  onRetry,
  onClose,
  initialSelectedId,
  onWork,
}: {
  onWork?: (id?: string) => void;
  initialSelectedId?: string;
  tasks: SceneTask[];
  details: SubagentTaskDetail[];
  error: string;
  onRetry: () => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [width, setWidth] = usePanelWidth('subagent', 420);
  const [selectedId, setSelectedId] = useState<string | undefined>(initialSelectedId);
  useLayoutEffect(() => setSelectedId(initialSelectedId), [initialSelectedId]);
  const [now, setNow] = useState(Date.now);
  const { active, completed, unknown, unfinished } = sceneTaskCounts(tasks);
  const overviewStatus =
    [
      active && t('activeCount', { active }),
      unfinished && t('unfinishedCount', { unfinished }),
      unknown && t('unknownCount', { unknown }),
      completed && t('completedCount', { completed }),
    ]
      .filter(Boolean)
      .join(' · ') || t('waitingForStatus');
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  const selected = tasks.find((task) => task.id === selectedId);
  const detail = details.find((item) => item.taskId === selectedId);
  const steps = detail?.steps || [];
  const resultStep =
    !selected ||
    isActiveTaskStatus(selected.status) ||
    selected.status === 'unknown' ||
    selected.status === 'timeout'
      ? undefined
      : steps.filter((step) => step.kind === 'message').at(-1);
  const execution = steps.filter(
    (step, index) =>
      ['tool', 'tool-result', 'message', 'thinking'].includes(step.kind) &&
      step !== resultStep &&
      !(
        step.kind === 'tool-result' &&
        steps.some((call) => call.kind === 'tool' && call.callId === step.callId)
      ) &&
      !(step.kind === 'thinking' && steps[index - 1]?.kind === 'thinking'),
  );
  const ordered = [...tasks].sort(
    (a, b) =>
      Number(isActiveTaskStatus(b.status)) - Number(isActiveTaskStatus(a.status)) ||
      b.createdAt - a.createdAt,
  );
  function elapsed(task: SceneTask) {
    return t('seconds', {
      value: Math.max(
        0,
        Math.floor(
          ((task.endedAt || (isActiveTaskStatus(task.status) ? now : task.createdAt)) -
            task.createdAt) /
            1000,
        ),
      ),
    });
  }
  function phase(task: SceneTask) {
    if (task.status === 'done' && (task.callback === 'failed' || task.callback === 'unconfirmed'))
      return CHAT_SCENE_ACTIVITY_LABELS['callback-failed'];
    if (task.status !== 'running') return labels()[task.status];
    const activity = details.find((item) => item.taskId === task.id)?.steps || [];
    const pending = activity.filter(
      (step) =>
        step.kind === 'tool' &&
        !activity.some((result) => result.kind === 'tool-result' && result.callId === step.callId),
    );
    const last = activity.filter((step) => !['started', 'finished'].includes(step.kind)).at(-1);
    return pending.length
      ? t('runningValue', { value: pending.map((step) => step.name).join(listSeparator) })
      : last?.kind === 'message'
        ? t('preparingResults')
        : t('thinking');
  }
  return (
    <WorkspaceDrawer
      ref={panel}
      onReplace={onClose}
      className={`client-file-viewer ${styles.panel}`}
      id="subagent-task-panel"
      style={{ '--file-preview-width': `${width}px` } as CSSProperties}
      aria-label={t('subagentSidebar')}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <PanelResizeHandle
        panel={panel}
        label={t('resizeSubagentSidebar')}
        width={width}
        onResize={setWidth}
        initial={420}
        min={280}
        max={800}
        reserve={320}
      />
      <header>
        {selected && (
          <button
            type="button"
            aria-label={t('backToSubagents')}
            onClick={() => setSelectedId(undefined)}
          >
            <Icon name="back" width="18" height="18" />
          </button>
        )}
        <strong>{selected ? t('executionDetails') : t('subagents')}</strong>
        <button type="button" aria-label={t('closeSubagentSidebar')} autoFocus onClick={onClose}>
          <Icon
            name="close"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
          />
        </button>
      </header>
      <div className={styles.body} key={selectedId || 'list'}>
        {error && (
          <p role="alert">
            {error} <button onClick={onRetry}>{commonText('retry')}</button>
          </p>
        )}
        {!selected ? (
          <>
            <div className={styles.overview} role="status">
              <strong>{t('subtasks', { count: tasks.length })}</strong>
              <span className={unfinished ? styles.overviewError : undefined}>
                {overviewStatus}
              </span>
            </div>
            {!tasks.length && <p>{t('noTaskHistoryForThisTurn')}</p>}
            <ul className={styles.list}>
              {ordered.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    className={styles.task}
                    data-status={task.status}
                    onClick={() => setSelectedId(task.id)}
                    aria-label={t('viewSubtaskValue', { value: task.brief || task.id })}
                  >
                    <span className={styles.taskIcon}>
                      <Icon
                        name="activity-tool"
                        width="22"
                        height="22"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                      />
                    </span>
                    <span className={styles.taskText}>
                      <strong>{task.brief?.split('\n')[0] || t('backgroundSubtasks')}</strong>
                      <span className={styles.status}>{phase(task)}</span>
                    </span>
                    <small>{elapsed(task)}</small>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <h2 className={styles.taskTitle}>{selected.brief?.split('\n')[0] || t('subagents')}</h2>
            <div className={styles.detailStatus} data-status={selected.status} role="status">
              <span className={styles.phase}>
                <ActivityIcon
                  name={
                    selected.status === 'done'
                      ? 'check'
                      : selected.status === 'cancelled'
                        ? 'stop'
                        : isActiveTaskStatus(selected.status)
                          ? 'think'
                          : 'error'
                  }
                />
                <strong>{phase(selected)}</strong>
              </span>
              <span>
                {elapsed(selected)}
                {selected.turns ? t('turns', { turns: selected.turns }) : ''}
              </span>
            </div>
            <details className={styles.brief}>
              <summary>
                <span>{commonText('taskDescription')}</span>
                <ActivityIcon name="chevron" />
              </summary>
              <p>{steps.find((step) => step.kind === 'started')?.input || selected.brief}</p>
            </details>
            {onWork && (
              <button type="button" onClick={() => onWork(selected.id)}>
                {t('continueInTasks')}
              </button>
            )}
            {selected.error && (
              <p className={styles.error} role="alert">
                {selected.error}
              </p>
            )}
            {selected.status === 'timeout' && detail && (
              <p className={styles.result}>{timeoutProgress(steps, selected.resultPreview)}</p>
            )}
            <details className={styles.steps} aria-label={t('subagentReasoning')}>
              <summary className={styles.processSummary}>
                <ActivityIcon name={isActiveTaskStatus(selected.status) ? 'think' : 'check'} />
                <span>
                  {isActiveTaskStatus(selected.status) ? phase(selected) : t('reasoning')}
                </span>
                <small>
                  {t('toolCalls', { count: steps.filter((step) => step.kind === 'tool').length })}
                </small>
                <ActivityIcon name="chevron" />
              </summary>
              {!detail ? (
                <p role="status">{t('loadingExecutionHistory')}</p>
              ) : !steps.length ? (
                <p>{t('missingSteps')}</p>
              ) : (
                <ol>
                  {execution.map((step, index) => {
                    const outcome =
                      step.kind === 'tool'
                        ? steps.find(
                            (item) => item.kind === 'tool-result' && item.callId === step.callId,
                          )
                        : undefined;
                    const ended = !!outcome;
                    const failed = step.failed || outcome?.failed;
                    const running =
                      selected.status === 'running' &&
                      (step.kind === 'tool'
                        ? !ended
                        : step.kind === 'thinking' && index === execution.length - 1);
                    const icon = failed
                      ? 'error'
                      : step.kind === 'thinking'
                        ? 'think'
                        : step.kind === 'tool'
                          ? 'tool'
                          : 'check';
                    return (
                      <li key={`${step.at}-${index}`} data-running={running} data-failed={failed}>
                        <div className={styles.stepHeading}>
                          <span className={styles.stepIcon}>
                            <ActivityIcon name={icon} />
                          </span>
                          <strong>
                            {step.kind === 'tool'
                              ? step.name
                              : step.kind === 'tool-result'
                                ? `${step.name} · ${step.failed ? t('failure') : commonText('done')}`
                                : step.kind === 'message'
                                  ? t('subagentReply')
                                  : running
                                    ? t('thinking')
                                    : t('thought')}
                          </strong>
                          <time>
                            {new Date(step.at).toLocaleTimeString(localeTag, {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })}
                          </time>
                        </div>
                        <div className={styles.stepContent}>
                          {step.kind === 'tool' && (
                            <small>
                              {failed
                                ? t('failed')
                                : ended
                                  ? commonText('completed')
                                  : running
                                    ? t('inProgress')
                                    : t('resultUnconfirmed')}
                            </small>
                          )}
                          {step.input && (
                            <>
                              <h4>{t('parameters')}</h4>
                              <pre>{step.input}</pre>
                            </>
                          )}
                          {outcome?.output && (
                            <>
                              <h4>{failed ? t('errorOutput') : t('output')}</h4>
                              <pre>{outcome.output}</pre>
                            </>
                          )}
                          {step.output &&
                            (step.kind === 'message' ? (
                              <Markdown content={step.output} className={styles.markdown} />
                            ) : (
                              <>
                                <h4>{t('output')}</h4>
                                <pre>{step.output}</pre>
                              </>
                            ))}
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </details>
            {resultStep?.output && (
              <section className={styles.result}>
                <h3>{t('executionResult')}</h3>
                <Markdown content={resultStep.output} className={styles.markdown} />
              </section>
            )}
          </>
        )}
      </div>
    </WorkspaceDrawer>
  );
}
