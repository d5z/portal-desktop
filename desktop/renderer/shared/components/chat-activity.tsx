import { localized, localeTag } from '../../../shared/i18n';
import { t } from '../locales/activity';
import { t as commonText } from '../locales/common';
import { ConnectorWorkspaceFile } from './connector-workspace-file';
import {
  isActiveTaskStatus,
  sceneTaskCounts,
  type SceneTask,
} from '../../../shared/subagent/tasks';
import StatusMark from './react-bits/status-mark/StatusMark';
import { Icon } from '../icons/icon';
import { LocalFileLink } from './local-file-link';
import { useEffect, useState, type ReactNode } from 'react';
import {
  displayReasoning,
  type ActivityDetail,
  type ActivityEntry,
  type ReplyWaitDiagnostics,
  type Run,
} from '../models/chat-activity';
import { CHAT_SCENE_ACTIVITY_LABELS } from '../../../shared/chat/activity';
import { ChatStatusRow } from './chat-status-row';
import bubble from '../assets/being/being-bubble.svg';
import bubbleStill from '../assets/being/being-bubble-still.svg';

// The standalone chat can inline SVGs. Whitespace ends a URL in srcset.
const bubbleSource = bubble.replace(/\s/g, encodeURIComponent);

function ThinkingButterfly() {
  return (
    <picture aria-hidden="true">
      <source media="(prefers-reduced-motion: no-preference)" srcSet={bubbleSource} />
      <img
        className="thinking-butterfly"
        src={bubbleStill}
        alt=""
        width={26}
        height={26}
        draggable={false}
      />
    </picture>
  );
}

const duration = (seconds: number) =>
  seconds < 60
    ? t('durationSeconds', { seconds })
    : t('durationMinutes', { minutes: Math.floor(seconds / 60), seconds: seconds % 60 });

function ActivityStep({
  entry,
  finished,
  initiallyOpen = false,
}: {
  entry: ActivityEntry;
  finished: boolean;
  initiallyOpen?: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const read = entry.readDetail;
  const [loaded, setLoaded] = useState<{ read: typeof read; value?: ActivityDetail }>();
  useEffect(() => {
    if (!open || !read) {
      setLoaded(undefined);
      return;
    }
    let active = true;
    void read().then(
      (value) => {
        if (active) setLoaded({ read, value });
      },
      () => {
        if (active) setLoaded({ read });
      },
    );
    return () => {
      active = false;
    };
  }, [open, read]);
  const payload = read && loaded?.read === read ? loaded.value : entry;
  const thought = entry.type === 'think' || entry.type === 'progress';
  const title = thought
    ? t('thinking')
    : entry.error
      ? entry.name || entry.label || commonText('tool')
      : entry.label || entry.name || commonText('tool');
  const display = (text: string) => (entry.type === 'think' ? displayReasoning(text) : text);
  const summary = thought
    ? display(entry.preview || entry.text || '')
    : entry.arg || entry.result || '';
  const detail = open && payload?.text ? display(payload.text) : summary;
  const preview = summary.trim().split(/\r?\n/, 1)[0].slice(0, 240);
  const toolStatus =
    entry.type === 'tool' && !entry.error
      ? entry.done
        ? 'done'
        : finished
          ? undefined
          : 'running'
      : undefined;
  return (
    <details
      className="run-entry"
      data-tool={!thought || undefined}
      data-warning={entry.error || undefined}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="run-entry-heading">
        <span className="run-entry-icon" aria-hidden="true">
          {toolStatus ? (
            <StatusMark
              className="run-tool-mark"
              status={toolStatus}
              size={16}
              color="currentColor"
              doneColor="currentColor"
              fillOpacity={0}
            />
          ) : (
            <Icon name={thought ? 'chat-clock' : 'chat-wrench'} />
          )}
          <span className="run-entry-disclosure">
            <Icon name="chat-chevron-right" />
          </span>
        </span>
        <span className="run-entry-title" title={title}>
          {title}
        </span>
        {preview && <span className="run-entry-chip">{preview}</span>}
        {toolStatus === 'running' && <small>{t('inProgress')}</small>}
      </summary>
      {open && (
        <div className="run-entry-detail">
          {!payload ? (
            <p role="status">{t('detailUnavailable')}</p>
          ) : thought ? (
            <>
              <p>{detail.slice(0, 20000) || t('waitingForReasoningFromServer')}</p>
              {entry.duration ? <small>{duration(entry.duration)}</small> : null}
            </>
          ) : (
            <div className="run-tool-details">
              {(entry.arg || entry.result) && (
                <p>{[entry.arg, entry.result].filter(Boolean).join('\n')}</p>
              )}
              {payload.nextAction && <p role="note">{payload.nextAction}</p>}
              {(entry.exitCode !== undefined ||
                entry.durationMs !== undefined ||
                entry.totalOutputBytes !== undefined) && (
                <dl>
                  {entry.exitCode !== undefined && (
                    <>
                      <dt>{t('exitCode')}</dt>
                      <dd>{entry.exitCode}</dd>
                    </>
                  )}
                  {entry.durationMs !== undefined && (
                    <>
                      <dt>{t('duration')}</dt>
                      <dd>
                        {(entry.durationMs / 1000).toLocaleString(localeTag, {
                          maximumFractionDigits: 2,
                        })}{' '}
                        {t('s')}
                      </dd>
                    </>
                  )}
                  {entry.totalOutputBytes !== undefined && (
                    <>
                      <dt>{t('outputSize')}</dt>
                      <dd>
                        {entry.totalOutputBytes.toLocaleString(localeTag)} {t('bytes')}
                      </dd>
                    </>
                  )}
                </dl>
              )}
              {payload.inputDetail && (
                <>
                  <h5>{t('arguments')}</h5>
                  <pre>{payload.inputDetail}</pre>
                </>
              )}
              {payload.resultDetail && (
                <>
                  <h5>{t('result')}</h5>
                  <pre>{payload.resultDetail}</pre>
                </>
              )}
              {entry.outputTruncated && <p role="note">{t('outputTruncated')}</p>}
            </div>
          )}
        </div>
      )}
    </details>
  );
}
function SubagentActivity({
  tasks,
  onOpen,
}: {
  tasks?: SceneTask[];
  onOpen?: (taskIds: string[], selectedId?: string) => void;
}) {
  if (!tasks?.length || !onOpen) return null;
  const running = tasks.filter((task) => task.status === 'running').length;
  const queued = tasks.filter((task) => task.status === 'queued').length;
  const failed = tasks.filter((task) =>
    ['failed', 'budget_exhausted', 'timeout'].includes(task.status),
  );
  const stopped = tasks.filter(
    (task) => task.status === 'cancelled' || task.status === 'interrupted',
  ).length;
  const unknown = tasks.filter((task) => task.status === 'unknown').length;
  const status = running
    ? 'running'
    : queued
      ? 'queued'
      : failed.length
        ? failed.every((task) => task.status === failed[0].status)
          ? failed[0].status
          : 'failed'
        : stopped
          ? 'stopped'
          : unknown
            ? 'unknown'
            : 'done';
  const label =
    [
      running && t('runningCount', { running }),
      queued && t('queuedCount', { queued }),
      failed.length &&
        t('statusCount', {
          length: failed.length,
          value: failed.every((task) => task.status === 'timeout')
            ? t('timedOut')
            : failed.every((task) => task.status === 'budget_exhausted')
              ? t('budgetExhausted')
              : t('failed'),
        }),
      stopped && t('stoppedCount', { stopped }),
      unknown && t('unknownCount', { unknown }),
    ]
      .filter(Boolean)
      .join(' · ') || t('allDone');
  return (
    <button
      type="button"
      className="run-subagent-activity"
      data-status={status}
      aria-label={t('viewSubagentRunDetails')}
      onClick={() =>
        onOpen(
          tasks.map((task) => task.id),
          tasks.length === 1 ? tasks[0].id : undefined,
        )
      }
    >
      <span className="run-subagent-mark" aria-hidden="true">
        {status === 'running' ? (
          <StatusMark status="running" size={14} color="currentColor" fillOpacity={0} />
        ) : (
          <Icon
            name={
              status === 'queued' || status === 'unknown'
                ? 'chat-clock'
                : status === 'stopped'
                  ? 'chat-stop'
                  : status === 'done'
                    ? 'chat-check'
                    : 'chat-error'
            }
          />
        )}
      </span>
      <span>{t('subagents', { count: tasks.length })}</span>
      <span className="run-subagent-status">{label}</span>
      <Icon name="chat-chevron-right" />
    </button>
  );
}
export function HistoricalSubagentActivity({
  tasks,
  onOpen,
}: {
  tasks: SceneTask[];
  onOpen?: (taskIds: string[], selectedId?: string) => void;
}) {
  return (
    <div className="chat-run">
      <details className="run-activity">
        <summary>
          <span className="run-icon" aria-hidden="true" />
          <span className="run-caption">
            <span className="run-label">{t('activity')}</span>
          </span>
          <span className="run-chevron" aria-hidden="true">
            <Icon name="chat-chevron-right" />
          </span>
        </summary>
        <div className="run-body">
          {onOpen ? (
            <SubagentActivity tasks={tasks} onOpen={onOpen} />
          ) : (
            <SceneScheduling tasks={tasks} hint="" />
          )}
        </div>
      </details>
    </div>
  );
}
export function ChatActivity({
  run,
  sceneLabel,
  showDetails = true,
  showProgress = true,
  showDuration = true,
  onOpenSubagents,
  errorAlreadyShown = false,
  superseded = false,
  children,
}: {
  run: Run;
  sceneLabel?: string;
  showDetails?: boolean;
  showProgress?: boolean;
  showDuration?: boolean;
  errorAlreadyShown?: boolean;
  superseded?: boolean;
  onOpenSubagents?: (taskIds: string[], selectedId?: string) => void;
  children?: ReactNode;
}) {
  const status = run.status || run.outcome || 'thinking';
  const repeatError = status === 'error' && errorAlreadyShown;
  const supersededNotice = superseded && status !== 'done';
  const previousFailure = superseded && status === 'error' && !repeatError && (
    <ChatStatusRow title={run.label || CHAT_SCENE_ACTIVITY_LABELS.error} detail={run.hint} />
  );
  if (run.end && status === 'stopped' && !run.entries.length && !run.scheduling?.tasks.length) {
    if (superseded) return null;
    return (
      <div className="chat-run">
        <ChatStatusRow
          title={t('runSummary', {
            label: run.label || t('stopped'),
            duration: duration(Math.max(0, Math.floor((run.end - run.start) / 1000))),
          })}
          tone="stopped"
          detail={sceneLabel}
        />
      </div>
    );
  }
  if (run.end && status === 'done' && !run.entries.length && !run.scheduling?.tasks.length) {
    if (!showDetails) return null;
    return (
      <div className="chat-run">
        <div className="run-activity">
          <div className="run-summary" role="status">
            <span className="run-icon" aria-hidden="true" />
            <span className="run-label">
              {t('elapsed')} {duration(Math.max(0, Math.floor((run.end - run.start) / 1000)))}
            </span>
          </div>
        </div>
      </div>
    );
  }
  const replyWait =
    run.replyWait &&
    !supersededNotice &&
    (status === 'timeout' || (run.waitingForReply && showProgress))
      ? run.replyWait
      : undefined;
  if (
    showDetails ||
    replyWait ||
    (onOpenSubagents && run.scheduling?.tasks.length) ||
    (run.end && run.entries.some((entry) => entry.type === 'tool' && entry.error))
  ) {
    return (
      <>
        {previousFailure}
        <DetailedChatActivity
          run={run}
          sceneLabel={sceneLabel}
          repeatError={repeatError}
          superseded={supersededNotice}
          onOpenSubagents={onOpenSubagents}
          showTrace={showDetails}
          showDuration={showDuration}
          replyWait={replyWait}
        >
          {children}
        </DetailedChatActivity>
      </>
    );
  }
  const attention = !superseded && !repeatError && ['error', 'timeout', 'stopped'].includes(status);
  const title = status === 'error' && run.label ? run.label : CHAT_SCENE_ACTIVITY_LABELS[status];
  const artifacts = [
    ...new Set(run.entries.flatMap((entry) => (entry.artifactPath ? [entry.artifactPath] : []))),
  ];
  const progress = !run.end && showProgress;
  if (
    !attention &&
    !progress &&
    !artifacts.length &&
    !run.entries.some((entry) => entry.workspaceFile || entry.workspaceError)
  )
    return previousFailure ? (
      <>
        {previousFailure}
        {children}
      </>
    ) : (
      (children ?? null)
    );
  return (
    <div className="chat-run">
      {previousFailure}
      {attention ? (
        <ChatStatusRow
          title={title}
          detail={[sceneLabel, run.hint || (run.label !== title ? run.label : '')]
            .filter(Boolean)
            .join(' · ')}
          tone={status === 'stopped' ? 'stopped' : 'error'}
        />
      ) : progress && (status === 'queued' || status === 'waiting' || status === 'reconnecting') ? (
        <ChatStatusRow
          title={run.label || CHAT_SCENE_ACTIVITY_LABELS[status]}
          detail={sceneLabel}
        />
      ) : (
        progress && (
          <div className="quiet-activity" data-status={status}>
            <div
              className="thinking-bubble"
              role="status"
              aria-label={CHAT_SCENE_ACTIVITY_LABELS[status]}
            >
              <ThinkingButterfly />
            </div>
            {sceneLabel && <span className="quiet-activity-scene">{sceneLabel}</span>}
          </div>
        )
      )}
      {[
        ...new Map(
          run.entries.flatMap((entry) =>
            entry.workspaceFile
              ? [[entry.workspaceFile.import_id, entry.workspaceFile] as const]
              : [],
          ),
        ).values(),
      ].map((file) => (
        <ConnectorWorkspaceFile key={file.import_id} initial={file} />
      ))}
      {run.entries
        .filter((entry) => entry.workspaceError)
        .map((entry, index) => (
          <p role="alert" key={`workspace-error-${index}`}>
            {t('workspaceRegistrationFailed')}
            {entry.workspaceError}
          </p>
        ))}
      {artifacts.length > 0 && (
        <div className="run-artifacts" aria-label={t('generatedFiles')}>
          {artifacts.map((path) => (
            <LocalFileLink key={path} path={path} card>
              {path.split(/[\\/]/).pop() || path}
            </LocalFileLink>
          ))}
        </div>
      )}
      {children}
    </div>
  );
}

const replyBoundaryLabels = localized(() => ({
  'message-stop': t('phaseEnded'),
  'sse-eof': t('sseEnded'),
  'stream-finished': t('streamEnded'),
  'history-recovery': t('checkingHistory'),
}));
const replyEventLabels = localized((): Record<string, string> => ({
  thinking: t('thinking'),
  reasoning: t('thinking'),
  tool_use: t('startedToolCall'),
  tool_result: t('toolResultReceived'),
  content_block_delta: t('replyFragmentReceived'),
}));
const activeStreamLabels = localized(() => ({
  idle: t('noActiveStreamReported'),
  running: t('serverReportsAnActiveStream'),
  finished: t('serverReportsStreamEnded'),
  unavailable: t('unableToConfirmServerActivity'),
}));
const replyCheckTime = (at: number) => new Date(at).toLocaleTimeString(localeTag);

function DetailedChatActivity({
  run,
  sceneLabel,
  repeatError,
  superseded,
  onOpenSubagents,
  showTrace = true,
  showDuration,
  replyWait,
  children,
}: {
  run: Run;
  sceneLabel?: string;
  repeatError: boolean;
  superseded: boolean;
  showTrace?: boolean;
  showDuration: boolean;
  replyWait?: ReplyWaitDiagnostics;
  children?: ReactNode;
  onOpenSubagents?: (taskIds: string[], selectedId?: string) => void;
}) {
  const [open, setOpen] = useState(false),
    [now, setNow] = useState(Date.now);
  const passive =
    run.waitingForReply && !run.scheduling?.tasks.some((task) => isActiveTaskStatus(task.status));
  const running = !run.end && !passive;
  const status = run.status || run.outcome || (passive ? 'waiting' : 'thinking');
  const settledSummary = !!run.end && (status === 'done' || superseded);
  const showElapsed = !passive && status !== 'reconnecting';
  const showHint =
    run.hint && !(status === 'working' && run.hint.trim() === CHAT_SCENE_ACTIVITY_LABELS.working);
  useEffect(() => {
    if (run.end || !showElapsed) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [run.end, showElapsed]);
  const tools = run.entries.filter((entry) => entry.type === 'tool');
  const flaggedTools = showTrace ? [] : tools.filter((entry) => entry.error);
  const pendingTools = tools.filter((entry) => !entry.done && !entry.error);
  const artifacts = [
    ...new Set(tools.flatMap((entry) => (entry.artifactPath ? [entry.artifactPath] : []))),
  ];
  const activeTool = pendingTools.at(-1);
  const activeLabel = activeTool?.label?.trim();
  const boundary = replyWait?.boundary ? replyBoundaryLabels()[replyWait.boundary] : undefined;
  const waitSummary =
    boundary ||
    (run.end
      ? t('finalReplyStillUnconfirmed')
      : replyWait?.httpStatus === 202
        ? t('waitingForReply')
        : t('checkingServerActivityAndReplyHistory'));
  const lastEvent = replyWait?.lastEvent;
  const active = replyWait?.active;
  const history = replyWait?.history;
  const summary = settledSummary
    ? showDuration
      ? t('elapsedTime', {
          value: duration(Math.max(0, Math.floor((run.end! - run.start) / 1000))),
        })
      : t('activity')
    : repeatError
      ? t('activity')
      : status === 'working' && activeLabel
        ? activeLabel
        : run.label;
  return (
    <div className="chat-run">
      <details
        className={`run-activity${running ? ' running' : ''}`}
        data-outcome={run.outcome}
        data-status={status}
        data-reply-wait={replyWait ? '' : undefined}
        data-autonomous-origin={run.autonomousOrigin}
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>
          {settledSummary ? (
            <span className="run-icon" aria-hidden="true" />
          ) : (
            <span
              className="run-icon"
              role="img"
              aria-label={
                repeatError ? t('activity') : run.label || CHAT_SCENE_ACTIVITY_LABELS[status]
              }
            >
              {running ? (
                <ThinkingButterfly />
              ) : (
                <Icon
                  name={
                    repeatError
                      ? 'chat-wrench'
                      : run.outcome === 'stopped'
                        ? 'chat-stop'
                        : run.outcome === 'error'
                          ? 'chat-error'
                          : status === 'timeout' || passive
                            ? 'chat-clock'
                            : 'chat-check'
                  }
                />
              )}
            </span>
          )}
          <span className="run-caption">
            <span
              className={settledSummary && showDuration ? 'run-label run-elapsed' : 'run-label'}
              title={settledSummary ? summary : run.hint || run.arg || summary}
            >
              {settledSummary || showTrace || replyWait || status === 'error'
                ? summary
                : run.end
                  ? t('reasoningDetails')
                  : run.label}
            </span>
            {!settledSummary && showElapsed && (
              <span className="run-elapsed">{`· ${duration(Math.max(0, Math.floor(((run.end || now) - run.start) / 1000)))}`}</span>
            )}
            {run.autonomousOrigin ? (
              <span className="run-origin" title={t('backgroundActivityDescription')}>
                {run.autonomousOrigin === 'callback' ? t('sbsCallback') : t('sbsActivity')}
              </span>
            ) : (
              sceneLabel && (
                <span className="message-scene" title={run.sceneId}>
                  {sceneLabel}
                </span>
              )
            )}
          </span>
          <span className="run-chevron" aria-hidden="true">
            <Icon name="chat-chevron-right" />
          </span>
        </summary>
        <div className="run-body">
          {open && replyWait && (
            <>
              <p className="run-hint">{waitSummary}</p>
              {showHint && <p className="run-hint">{run.hint}</p>}
              <dl className="run-wait-details">
                {replyWait.httpStatus !== undefined && (
                  <>
                    <dt>{t('requestSent')}</dt>
                    <dd>HTTP {replyWait.httpStatus}</dd>
                  </>
                )}
                <dt>{t('latestProgress')}</dt>
                <dd>
                  {lastEvent
                    ? `${replyEventLabels()[lastEvent.type]} · ${lastEvent.source === 'sse' ? 'SSE' : t('eventReplay')} · ${replyCheckTime(lastEvent.at)}`
                    : t('noMessageContentOrActivityYet')}
                </dd>
                <dt>{t('activeStreamCheck')}</dt>
                <dd>
                  {active
                    ? [
                        activeStreamLabels()[active.state],
                        active.status !== undefined ? `HTTP ${active.status}` : undefined,
                        replyCheckTime(active.at),
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : t('waitingForResult')}
                </dd>
                <dt>{t('historyCheck')}</dt>
                <dd>
                  {history
                    ? `${history.failed ? t('queryFailed') : t('missingFinalReply')} · ${replyCheckTime(history.at)}`
                    : t('waitingForResult')}
                </dd>
              </dl>
            </>
          )}
          <SubagentActivity tasks={run.scheduling?.tasks} onOpen={onOpenSubagents} />
          {open && flaggedTools.length > 0 && (
            <div className="run-list">
              {flaggedTools.map((entry, i) => (
                <ActivityStep
                  key={entry.id || entry.toolCallId || i}
                  entry={entry}
                  finished={!!run.end}
                  initiallyOpen
                />
              ))}
            </div>
          )}
          {open && showTrace && (
            <>
              {tools.length > 0 && !run.scheduling?.tasks.length && (
                <div className="run-metrics">
                  <span>{t('toolCallCount', { count: tools.length })}</span>
                  {!run.end && pendingTools.length > 0 && (
                    <span>
                      {pendingTools.length} {t('running')}
                    </span>
                  )}
                </div>
              )}
              {showHint && !superseded && !replyWait && <p className="run-hint">{run.hint}</p>}
              {!run.end && run.context && <p className="run-hint">{run.context}</p>}
              {run.scheduling && !onOpenSubagents && <SceneScheduling {...run.scheduling} />}
              <div className="run-list">
                {run.entries.map((entry, i) => (
                  <ActivityStep
                    key={entry.id || entry.toolCallId || i}
                    entry={entry}
                    finished={!!run.end}
                  />
                ))}
                {!run.entries.length && !run.scheduling && (
                  <p className="run-empty">
                    {run.end ? t('noAdditionalActivityForThisTurn') : t('waitingForResponse')}
                  </p>
                )}
              </div>
            </>
          )}
        </div>
      </details>
      {status === 'error' && !superseded && !repeatError && showHint && (!open || !showTrace) && (
        <p role="alert" className="run-hint run-wait-summary">
          {run.hint}
        </p>
      )}
      {replyWait && !open && (
        <p role="status" className="run-hint run-wait-summary">
          {waitSummary}
          {status === 'timeout' ? t('refreshTheConversation') : ''}
        </p>
      )}
      {[
        ...new Map(
          run.entries.flatMap((entry) =>
            entry.workspaceFile
              ? [[entry.workspaceFile.import_id, entry.workspaceFile] as const]
              : [],
          ),
        ).values(),
      ].map((file) => (
        <ConnectorWorkspaceFile key={file.import_id} initial={file} />
      ))}
      {run.entries
        .filter((entry) => entry.workspaceError)
        .map((entry, index) => (
          <p role="alert" key={`workspace-error-${index}`}>
            {t('workspaceRegistrationFailed')}
            {entry.workspaceError}
          </p>
        ))}
      {artifacts.length > 0 && (
        <div className="run-artifacts" aria-label={t('generatedFiles')}>
          {artifacts.map((path) => (
            <LocalFileLink key={path} path={path} card>
              {path.split(/[\\/]/).pop() || path}
            </LocalFileLink>
          ))}
        </div>
      )}
      {children}
    </div>
  );
}

const labels = localized((): Record<SceneTask['status'], string> => ({
  queued: t('waitingToRun'),
  running: t('runningInBackground'),
  done: t('runComplete'),
  failed: t('runFailed'),
  cancelled: commonText('canceled'),
  interrupted: t('interrupted'),
  unknown: t('syncingStatus'),
  budget_exhausted: t('taskLimitReached'),
  timeout: t('runTimedOut'),
}));
export function SceneScheduling({ tasks, hint }: { tasks: SceneTask[]; hint: string }) {
  if (!tasks.length && !hint) return null;
  const { active, completed, unknown, unfinished } = sceneTaskCounts(tasks);
  const summary =
    [
      active && t('activeCount', { active }),
      unfinished && t('unfinishedCount', { unfinished }),
      unknown && t('unknownCount', { unknown }),
      completed && t('completedCount', { completed, length: tasks.length }),
    ]
      .filter(Boolean)
      .join(' · ') || t('waitingToSyncStatus');
  return (
    <section className="scene-scheduling scene-task-list" aria-label={t('conversationScheduling')}>
      <header className="scene-task-header">
        <h4>
          <span className={active ? 'scene-task-spinner' : ''} aria-hidden="true" />
          {t('backgroundTasks')}
        </h4>
        <span className={`scene-task-summary${unfinished ? ' has-failures' : ''}`} role="status">
          {summary}
        </span>
      </header>
      {hint && <pre>{hint}</pre>}
      {tasks.length > 0 && (
        <p className="scene-task-note">{t('tasksRunIndependentlyInTheBackground')}</p>
      )}
      <ul>
        {[...tasks]
          .reverse()
          .slice(0, 30)
          .map((task) => (
            <li key={task.id} data-status={task.status}>
              <div className="scene-task-row">
                <span className="scene-task-status">{labels()[task.status]}</span>
                <strong className="scene-task-brief">{task.brief || t('backgroundSubtask')}</strong>
                <time dateTime={new Date(task.createdAt).toISOString()}>
                  {new Date(task.createdAt).toLocaleString(localeTag)} · {task.id}
                  {task.turns ? t('turnCount', { turns: task.turns }) : ''}
                </time>
              </div>
              {task.error && <p className="scene-task-error">{task.error}</p>}
            </li>
          ))}
      </ul>
    </section>
  );
}
