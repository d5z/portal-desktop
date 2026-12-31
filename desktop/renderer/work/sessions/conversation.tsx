import { useEffectEvent, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { isActiveTaskStatus } from '../../../shared/subagent/tasks';
import { workImageAccept } from '../../../shared/work/attachments';
import type { WorkItem } from '../../../shared/work/domain';
import { workStatus, workTurnRequest } from '../../../shared/work/view';
import type { AppModel } from '../../app/models/app';
import { t } from '../../locales/work';
import { IconButton } from '../../shared/components/icon-button';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import StatusMark from '../../shared/components/react-bits/status-mark/StatusMark';
import { RichComposer, type ComposerHandle } from '../../shared/components/rich-composer';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { t as commonText } from '../../shared/locales/common';
import {
  dispatchShortcuts,
  shortcutAria,
  shortcutKeys,
  useKeyboard,
  useShortcutBindings,
} from '../../shared/shortcuts';
import { WorkButton, WorkIconButton } from '../components/controls';
import type { SessionRunTarget } from '../models/work';
import { WorkRunStatusIcon } from '../tasks/stage-mark';
import styles from '../work.module.scss';
import { WorkAttachmentTile } from './attachment';
import { WorkExecutorMark } from './executor-mark';
import { WorkModelPicker } from './model-picker';
import { WorkTurn } from './turn';

const historyPageSize = 20;

export function WorkConversation({
  app,
  endpoint,
  sceneId,
  composerRef,
  conversationItem,
  managedChat,
  hasStructuredPlan,
  openPlace,
  newProject,
  confirmStop,
  renderMenu,
}: {
  app: Pick<AppModel, 'work' | 'chatLayout' | 'api' | 'toastError' | 'openSubagentSettings'>;
  endpoint: string;
  sceneId: string;
  composerRef: RefObject<ComposerHandle | null>;
  conversationItem?: WorkItem;
  managedChat: boolean;
  hasStructuredPlan: boolean;
  openPlace: (target: PlaceTarget) => void;
  newProject: () => void;
  confirmStop: (target: SessionRunTarget) => void;
  renderMenu: (refresh: () => void) => ReactNode;
}) {
  const work = app.work;
  const selected = work.selected;
  const selectedItem = work.item;
  const latest = selected?.tasks.at(-1);
  const workSendKeys = shortcutKeys('sendWork', useShortcutBindings());
  useKeyboard((event) => {
    const input = event.target;
    if (
      !(input instanceof HTMLElement) ||
      !input.matches('#work-message:is(textarea:not(:disabled), [contenteditable="true"])') ||
      document.querySelector('dialog[open]')
    )
      return;
    dispatchShortcuts(event, {
      sendWork: () => {
        input.closest('form')?.requestSubmit();
      },
    });
  });
  const attachmentInput = useRef<HTMLInputElement>(null);
  const pickerTarget = useRef<{ id: string | undefined } | undefined>(undefined);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followBottom = useRef(true);
  const conversationKey = work.creating ? work.newDraftKey() : selected?.id;
  const viewKey = work.viewKey;
  const historyAnchor = useRef<{ height: number; top: number } | undefined>(undefined);
  const focusedResult = useRef('');
  const conversation = work.conversation;
  const resultIndex = work.resultTurnId
    ? conversation.findIndex((row) => row.task.id === work.resultTurnId)
    : -1;
  const visibleTurns = (selected && work.historyTurns.get(selected.id)) || historyPageSize;
  const historyEnd =
    resultIndex < 0
      ? conversation.length
      : Math.min(conversation.length, resultIndex + historyPageSize);
  const historyStart =
    resultIndex < 0
      ? Math.max(0, conversation.length - visibleTurns)
      : Math.max(0, historyEnd - historyPageSize);
  const refreshSession = () =>
    void work
      .refresh({ session: true })
      .then(() => {
        if (work.endpoint !== endpoint || work.viewKey !== viewKey || !scrollRef.current) return;
        followBottom.current = true;
        if (work.resultTurnId) {
          work.resultTurnId = '';
          work.changed();
        }
        if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      })
      .catch(app.toastError);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const anchor = historyAnchor.current;
    if (el && anchor) {
      el.scrollTop = anchor.top + el.scrollHeight - anchor.height;
      historyAnchor.current = undefined;
    }
  }, [historyStart]);
  const restoreConversation = useEffectEvent(() => {
    followBottom.current = !work.viewScroll.has(viewKey + ':conversation');
    if (!work.resultTurnId) composerRef.current?.focus();
  });
  useLayoutEffect(() => {
    restoreConversation();
  }, [conversationKey]);
  useLayoutEffect(() => {
    if (
      resultIndex >= 0 &&
      focusedResult.current !== work.resultTurnId &&
      !work.viewScroll.has(viewKey + ':conversation')
    ) {
      const turn = scrollRef.current?.querySelector<HTMLElement>(
        `[data-turn-id="${CSS.escape(work.resultTurnId)}"]`,
      );
      if (turn) {
        focusedResult.current = work.resultTurnId;
        followBottom.current = false;
        turn.scrollIntoView({ block: 'start' });
        turn.focus({ preventScroll: true });
      }
      return;
    }
    if (!work.resultTurnId) focusedResult.current = '';
    if (followBottom.current && scrollRef.current)
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [
    conversationKey,
    viewKey,
    work.viewScroll,
    resultIndex,
    work.resultTurnId,
    work.details,
    app.chatLayout,
    work.sending,
  ]);
  const draft = work.creating ? work.newDraft : selected ? work.drafts[selected.id] || '' : '';
  const draftAttachments = work.runs.draftAttachments;
  const missingReworkFeedback = work.runs.missingReworkFeedback;
  const shownTurnId = work.runs.shownTurnId;
  const addAttachments = (files: FileList, target = { id: shownTurnId }) => {
    if (!files.length || work.sending) return;
    try {
      work.runs.addDraftAttachments(Array.from(files), target);
    } catch (error) {
      app.toastError(error);
    }
  };
  const currentProject = work.creating
    ? work.draftProject
    : work.projects.find((item) => item.id === selected?.tasks[0].projectId);
  const steering = latest?.status === 'running';
  const waitingForTurn = steering && work.currentAgent?.capabilities?.steer === false;
  const failed =
    latest &&
    !isActiveTaskStatus(latest.status) &&
    latest.status !== 'done' &&
    latest.status !== 'unknown';
  const retryUnavailable = !work.canRetryTurn(latest);
  const syncing = work.runs.statusUnconfirmed;
  const earlierTurn = resultIndex >= 0 && resultIndex < conversation.length - 1;
  const statusLabel = earlierTurn
    ? t('earlierTurn')
    : syncing
      ? t('statusUnconfirmed')
      : latest && workStatus[latest.status];
  const needsConfirmation = !work.creating && work.runs.needsTurnConfirmation;
  const archiving =
    !work.creating &&
    !syncing &&
    hasStructuredPlan &&
    selectedItem?.stage === 'in_progress' &&
    latest &&
    !isActiveTaskStatus(latest.status);
  const canSubmit =
    !work.sending &&
    !archiving &&
    !syncing &&
    !needsConfirmation &&
    !missingReworkFeedback &&
    (!!draft.trim() || draftAttachments.length > 0) &&
    (!draftAttachments.length || !!work.attachmentMode) &&
    !waitingForTurn &&
    work.ready &&
    (work.creating ? !!sceneId : latest?.status !== 'queued');
  return (
    <div className={styles.sessionChat} data-composing={work.creating || undefined}>
      {selected && !work.creating && (
        <div className={styles.sessionToolbar}>
          <div className={styles.sessionIdentity}>
            {latest && (
              <span className={styles.sessionState} role="status" aria-label={t('actualRunStatus')}>
                <WorkExecutorMark
                  executor={latest.runtimeExecutor || latest.executor || 'internal'}
                  showName
                />
                <span>{statusLabel}</span>
              </span>
            )}
            {!conversationItem && !currentProject && <small>{t('standaloneSession')}</small>}
            {work.awaitingStop && <span role="status">{t('waitingForStopConfirmation')}</span>}
            <div className={styles.sessionControls} role="group" aria-label={t('sessionActions')}>
              {conversationItem && (
                <WorkButton
                  compact
                  variant="secondary"
                  onClick={() => work.select(conversationItem.id)}
                >
                  {t('openParentTask')}
                </WorkButton>
              )}
              {syncing && !earlierTurn && (
                <WorkButton
                  compact
                  variant="secondary"
                  disabled={work.refreshingSession}
                  onClick={refreshSession}
                >
                  {t('checkAgain')}
                </WorkButton>
              )}
              {latest && (
                <details className={styles.standaloneSessionInfo}>
                  <summary>
                    <span>{t('sessionDetails')}</span>
                    <WorkIcon name="chevron-down" width="12" height="12" />
                  </summary>
                  <div className={styles.sessionInfoBody}>
                    <dl>
                      <dt>{t('sessionId')}</dt>
                      <dd>{selected.id}</dd>
                      {(latest.workdir || currentProject?.directory) && (
                        <>
                          <dt>{t('workingFolder')}</dt>
                          <dd>{latest.workdir || currentProject?.directory}</dd>
                        </>
                      )}
                    </dl>
                    {conversation.length > 0 && (
                      <ol aria-label={t('runHistoryList')}>
                        {conversation.map(({ task }, index) => (
                          <li key={task.id}>
                            <WorkButton
                              compact
                              onClick={() => {
                                work.resultTurnId = task.id;
                                work.changed();
                              }}
                            >
                              {t('turnStatus', {
                                turn: index + 1,
                                status: workStatus[task.status],
                              })}
                            </WorkButton>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                </details>
              )}
              <WorkIconButton
                icon="refresh"
                compact
                label={t('refreshSessionStatus')}
                pending={work.refreshingSession}
                onClick={refreshSession}
              />
              {renderMenu(refreshSession)}
            </div>
          </div>
        </div>
      )}
      {!work.creating && (
        <div
          className={styles.conversation}
          data-work-scroll="conversation"
          data-chat-layout={app.chatLayout}
          ref={scrollRef}
          onScroll={(event) => {
            const el = event.currentTarget;
            followBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          <div className={styles.document}>
            {managedChat && selectedItem && (
              <h2 className={styles.sessionTaskTitle}>{selectedItem.title}</h2>
            )}
            {work.detailLoading && (
              <p role="status" className={styles.hint}>
                {t('loadingConversation')}
              </p>
            )}
            {historyStart > 0 && !work.resultTurnId && (
              <button
                className={styles.loadHistory}
                onClick={() => {
                  const el = scrollRef.current;
                  historyAnchor.current = el
                    ? { height: el.scrollHeight, top: el.scrollTop }
                    : undefined;
                  followBottom.current = false;
                  if (selected) work.historyTurns.set(selected.id, visibleTurns + historyPageSize);
                  work.changed();
                }}
              >
                {t('earlierTurns', { historyStart })}
              </button>
            )}
            {conversation.slice(historyStart, historyEnd).map(({ task, steps }, index) => {
              const input =
                task.userMessage ||
                steps.find((step) => step.kind === 'started')?.input ||
                task.brief;
              const firstRunId = historyStart + index === 0 ? selected?.id : undefined;
              return (
                <WorkTurn
                  key={task.id}
                  task={task}
                  steps={steps}
                  timeoutSummary={
                    task.status === 'timeout'
                      ? work.results.entries.find((result) => result.id === task.id)?.summary
                      : undefined
                  }
                  timeoutFiles={
                    task.status === 'timeout'
                      ? conversationItem?.executions?.find((run) => run.resultId === task.id)?.files
                      : undefined
                  }
                  request={workTurnRequest(input, conversationItem, firstRunId, work.goals)}
                  detail={!work.detailLoading}
                  endpoint={endpoint}
                  onPlace={openPlace}
                />
              );
            })}
            {work.resultTurnId && (
              <button
                className={styles.loadHistory}
                onClick={() => {
                  work.resultTurnId = '';
                  followBottom.current = true;
                  work.changed();
                }}
              >
                {t('backToLatestTurn')}
              </button>
            )}
            {work.sending &&
              (draft || draftAttachments.length > 0) &&
              (!latest || !isActiveTaskStatus(latest.status)) && (
                <div className={styles.turn}>
                  {draft && (
                    <div className={styles.userMessage}>
                      <ChatMessageMarkdown
                        sent
                        inlineFileLinks
                        content={draft}
                        className={styles.bubble}
                        onPlace={openPlace}
                      />
                    </div>
                  )}
                  <div className={styles.progress} role="status">
                    <StatusMark status="running" size={14} color="currentColor" fillOpacity={0} />
                    <span>{t('sending')}</span>
                  </div>
                </div>
              )}
          </div>
        </div>
      )}
      {!work.creating && latest?.historyOnly ? (
        <div className={styles.composerDock}>
          <p className={styles.hint} role="status">
            {latest.historySummary || conversation.at(-1)?.task.historySummary
              ? t('localHistorySummaryHint')
              : t('localHistoryReadOnlyHint')}
          </p>
        </div>
      ) : (
        <div className={styles.composerDock}>
          {work.creating && (
            <h2 className={styles.newConversation}>
              {work.currentAgent
                ? t('chatWithAgent', { name: work.currentAgent.name })
                : t('startANewConversation')}
            </h2>
          )}
          <div className={styles.composerFrame}>
            <div className={styles.composerContext}>
              {(currentProject || work.creating) && (
                <WorkIcon name="project" width="14" height="14" />
              )}
              {work.creating ? (
                <select
                  aria-label={t('sessionProject')}
                  value={work.newProjectId}
                  disabled={work.sending}
                  onChange={(event) => work.selectDraftProject(event.target.value)}
                >
                  <option value="">{t('standaloneSession')}</option>
                  {work.newProjectId && !currentProject && (
                    <option disabled value={work.newProjectId}>
                      {t('projectNotSynced')}
                    </option>
                  )}
                  {work.projects.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              ) : (
                (currentProject || work.creating) && (
                  <span>{currentProject?.name || t('noProjectSelected')}</span>
                )
              )}
              {!work.creating && latest && (
                <span className={styles.sessionState} role="status" aria-label={t('runStatus')}>
                  <WorkRunStatusIcon status={syncing ? 'unknown' : latest.status} />
                  {statusLabel}
                </span>
              )}
              {work.creating && (
                <IconButton
                  label={t('newProject')}
                  aria-haspopup="dialog"
                  disabled={work.sending}
                  onClick={newProject}
                >
                  <WorkIcon name="add" width="14" height="14" />
                </IconButton>
              )}
            </div>
            <form
              className={styles.composer}
              onPasteCapture={(event) => {
                if (!event.clipboardData.files.length) return;
                event.preventDefault();
                event.stopPropagation();
                addAttachments(event.clipboardData.files);
              }}
              onDragOver={(event) => {
                if (event.dataTransfer.types.includes('Files')) event.preventDefault();
              }}
              onDrop={(event) => {
                if (!event.dataTransfer.files.length) return;
                event.preventDefault();
                addAttachments(event.dataTransfer.files);
              }}
              onSubmit={(event) => {
                event.preventDefault();
                if (canSubmit)
                  void (
                    work.creating
                      ? work.createTask(sceneId, app.api.prepareWorkSessionDirectory)
                      : work.send(false, sceneId, shownTurnId)
                  ).catch(app.toastError);
              }}
            >
              {draftAttachments.length > 0 && (
                <div
                  className={styles.draftAttachments}
                  role="group"
                  aria-label={t('pendingAttachments')}
                >
                  {draftAttachments.map((source, index) => (
                    <WorkAttachmentTile
                      key={index}
                      source={source}
                      endpoint={endpoint}
                      disabled={work.sending}
                      remove={() => work.runs.removeDraftAttachment(index)}
                    />
                  ))}
                </div>
              )}
              <RichComposer
                key={conversationKey}
                textareaRef={composerRef}
                id="work-message"
                aria-label={work.creating ? t('sendAMessageToStart') : t('continueWithTheSubagent')}
                placeholder={
                  waitingForTurn
                    ? t('sendAfterThisTurnEnds')
                    : steering
                      ? t('addInstructionsToThisTurn')
                      : work.creating
                        ? t('taskPlaceholder')
                        : t('continueThisWork')
                }
                value={draft}
                disabled={work.sending}
                onChange={(value) => {
                  if (work.creating) work.newDraft = value;
                  else if (selected) work.runs.editDraft(selected.id, value, shownTurnId);
                  work.changed();
                }}
                aria-keyshortcuts={shortcutAria(workSendKeys)}
              />
              <div className={styles.composerActions}>
                {work.creating ? (
                  <div className={styles.composerSelectors}>
                    <label className={styles.composerExecutor}>
                      <span aria-hidden="true">
                        <WorkExecutorMark executor={work.currentExecutor} />
                      </span>
                      <select
                        aria-label={commonText('executor')}
                        value={work.currentExecutor}
                        disabled={work.sending}
                        onChange={(event) => {
                          work.executor = event.target.value;
                          work.changed();
                        }}
                      >
                        {!work.currentExecutor && (
                          <option value="" disabled hidden>
                            {t('chooseAnAvailableExecutor')}
                          </option>
                        )}
                        {work.executorChoices.map((agent) => (
                          <option key={agent.id} value={agent.id}>
                            {agent.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {work.currentAgent?.capabilities?.models && (
                      <WorkModelPicker
                        key={endpoint + ':' + work.executor}
                        endpoint={endpoint}
                        executor={work.executor}
                        value={work.runs.sessionModel}
                        disabled={work.sending}
                        onChange={work.runs.selectSessionModel}
                      />
                    )}
                  </div>
                ) : (
                  <div className={styles.composerRecipient}>
                    {t('sendTo')} <WorkExecutorMark executor={work.currentExecutor} showName />
                    {work.currentExecutor === 'internal' &&
                      work.currentAgent?.capabilities?.models && (
                        <>
                          <WorkModelPicker
                            key={endpoint}
                            endpoint={endpoint}
                            executor="internal"
                            value={work.runs.sessionModel}
                            disabled={work.sending}
                            onChange={work.runs.selectSessionModel}
                          />
                          {latest && isActiveTaskStatus(latest.status) && (
                            <span>{t('modelNextTurn')}</span>
                          )}
                        </>
                      )}
                  </div>
                )}
                <div className={styles.runActions}>
                  {work.attachmentMode && (
                    <>
                      <input
                        key={conversationKey}
                        ref={attachmentInput}
                        aria-label={t('chooseAttachments')}
                        type="file"
                        multiple
                        hidden
                        accept={work.attachmentMode === 'image' ? workImageAccept : undefined}
                        onClick={() => {
                          pickerTarget.current = { id: shownTurnId };
                        }}
                        onChange={(event) => {
                          if (event.currentTarget.files)
                            addAttachments(event.currentTarget.files, pickerTarget.current);
                          pickerTarget.current = undefined;
                          event.currentTarget.value = '';
                        }}
                      />
                      <IconButton
                        label={work.attachmentMode === 'image' ? t('addImage') : t('addAttachment')}
                        disabled={work.sending}
                        onClick={() => attachmentInput.current?.click()}
                      >
                        <WorkIcon name="attach" width="16" height="16" />
                      </IconButton>
                    </>
                  )}
                  {latest && isActiveTaskStatus(latest.status) && (
                    <IconButton
                      type="button"
                      label={latest.status === 'queued' ? t('withdrawQueuedRun') : t('stopThisRun')}
                      disabled={
                        work.sending || !!work.awaitingStop || syncing || !work.sessionRunTarget
                      }
                      onClick={() => {
                        const target = work.sessionRunTarget;
                        if (target) confirmStop(target);
                      }}
                    >
                      <WorkIcon name="stop" width="14" height="14" />
                    </IconButton>
                  )}
                  {failed && !latest.requestTooLarge && !retryUnavailable && (
                    <button
                      type="button"
                      disabled={work.sending || !work.ready || syncing || archiving}
                      onClick={() =>
                        void work.retry(latest, sceneId, shownTurnId).catch(app.toastError)
                      }
                    >
                      {t('retryThisRun')}
                    </button>
                  )}
                  {(!latest ||
                    !isActiveTaskStatus(latest.status) ||
                    (steering && !waitingForTurn)) && (
                    <IconButton
                      className={`${styles.send} ${styles.primaryButton}`}
                      type="submit"
                      label={
                        work.sending
                          ? t('sendingLabel')
                          : steering
                            ? t('addInstructions')
                            : t('send')
                      }
                      disabled={!canSubmit}
                    >
                      <WorkIcon name="send" width="16" height="16" />
                    </IconButton>
                  )}
                </div>
              </div>
            </form>
          </div>
          {work.creating && work.sending && (
            <p role="status" className={styles.hint}>
              {t('sending')}
            </p>
          )}
          {missingReworkFeedback && (
            <p role="status" className={styles.hint}>
              {t('addReworkFeedback')}
            </p>
          )}
          {archiving && (
            <p role="status" className={styles.hint}>
              {t('collectingPreviousDelivery')}
            </p>
          )}
          {!syncing && needsConfirmation && selected && shownTurnId && (
            <p role="status" className={styles.hint}>
              {t('draftTurnChanged')}
              <WorkButton
                compact
                variant="secondary"
                disabled={work.sending}
                onClick={() => work.runs.confirmDraftTurn(selected.id, shownTurnId)}
              >
                {t('confirmCurrentTurn')}
              </WorkButton>
            </p>
          )}
          {syncing && (
            <p role="status" className={styles.hint}>
              {earlierTurn ? t('earlierTurnHint') : t('syncingRun')}
            </p>
          )}
          {!syncing && waitingForTurn && retryUnavailable && (
            <p role="status" className={styles.hint}>
              {t('reviewAfterThisTurn')}
            </p>
          )}
          {!syncing && failed && retryUnavailable && (
            <p role="status" className={styles.hint}>
              {t('retryUnavailable')}
            </p>
          )}
          {!work.creating && latest && !isActiveTaskStatus(latest.status) && canSubmit && (
            <p role="status" className={styles.hint}>
              {t('runEndedDraft')}
            </p>
          )}

          {!work.ready && (
            <p className={styles.hint}>
              {work.creating && work.newProjectId && !currentProject
                ? t('projectNotSynced')
                : work.currentAgent?.message || t('executorIsNotReady')}
              {work.currentExecutor === 'internal' && (
                <button type="button" onClick={() => app.openSubagentSettings()}>
                  {t('viewSettings')}
                </button>
              )}
              {work.currentAgent?.capabilities?.connect && !work.currentAgent.available && (
                <button type="button" onClick={() => void work.connectAgent(work.currentExecutor)}>
                  {t('connectName', { name: work.currentAgent.name })}
                </button>
              )}
            </p>
          )}
          {work.connectionNotice && (
            <p role="status" className={styles.hint}>
              {work.connectionNotice}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
