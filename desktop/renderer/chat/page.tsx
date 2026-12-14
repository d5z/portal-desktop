import { t } from '../locales/chat';
import { t as commonText } from '../shared/locales/common';
import {
  shortcutAria,
  shortcutKeys,
  shortcutLabel,
  useShortcutBindings,
} from '../shared/shortcuts';
import { ConnectorResourceAction } from '../shared/components/connector-workspace-file';
import { chatConnectorResources } from '../shared/services/connector-resources';
import { HomeFileAction } from '../shared/components/being-files';
import { requestHomeFilePreview } from '../shared/services/home-file-preview';
import { Toast } from '../shared/components/toast';
import { ChatTooltipGroup } from '../shared/components/chat-action-tooltip';
import useMemoizedFn from 'ahooks/es/useMemoizedFn';
import { useFileDrop } from './hooks/use-file-drop';
import { useChatViewport } from './hooks/use-chat-viewport';
import { useMessageSelection } from './hooks/use-message-selection';
import { useChatShortcuts } from './hooks/use-chat-shortcuts';
import { LocalFileAction, requestLocalFilePreview } from '../shared/components/local-file-link';
import { useHistoryNavigation } from './hooks/use-history-navigation';
import { useHistoryWindow } from './hooks/use-history-window';
import { hasAttachmentMessage, originalMessageText } from './components/message-content';
import { SurfaceContext } from '../shared/intelligent-ui/surface-view';
import { SurfaceTimeline } from '../shared/intelligent-ui/surfaces';
import { IntelligentUIExamples, type UIExampleId } from './components/intelligent-ui-examples';
import { groupVisibleMessages, replyBubbles, placeReplyActivity } from './models/reply-bubbles';
import { WorkRunDock } from './components/work-run-dock';
import { WorkTaskPreview } from './components/work-task-preview';
import { isWorkProjectId, workDraftLink, type PlaceTarget } from '../shared/lib/navigation';
import { workProgressRows } from './models/work-progress';
import { currentWorkContext, splitSchedulingHint, withScheduling } from './models/scheduling';
import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { type Message, type RuntimeOptions } from './models/chat';
import { sceneItems, sceneName } from './models/scenes';
import { useModel } from '../shared/hooks/use-model';
import { usePointerFocus } from '../shared/hooks/use-pointer-focus';
import { CodeClipboard, WorkTaskTitles } from '../shared/components/markdown';
import { useMessageMenu } from '../shared/components/message-menu';
import { TemperatureGlow, ChatMessages, type ChatViewProps } from './components/messages';
import { ChatStatusRow } from '../shared/components/chat-status-row';

import { MessageViewport } from './components/message-viewport';
import { ChatSettings } from './components/settings';
import { ChatInfoPanels } from './components/panels';
import { EditContextMenu } from '../shared/components/context-menu';
import { composerWorkReferences } from './services/composer-command-context';
import { ChatIndex } from './components/navigation';
import { useChatSession } from './hooks/use-chat-session';
import { useChatLayout } from './hooks/use-chat-layout';
import { useChatBridge } from './hooks/use-chat-bridge';
import { ChatHeader } from './components/chat-header';
import { ComposerDock } from './components/composer-dock';

class ChatErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="chat-error">
        <ChatStatusRow
          title={t('chatDidNotFinishLoading')}
          tone="error"
          retry={{ label: t('reload'), run: () => location.reload() }}
        />
      </div>
    ) : (
      this.props.children
    );
  }
}
export function ChatApp({
  connection,
  keywordNavigation = true,
  mobileWeb = false,
}: {
  connection?: RuntimeOptions['connection'];
  keywordNavigation?: boolean;
  mobileWeb?: boolean;
} = {}) {
  usePointerFocus(
    typeof document !== 'undefined' && document.documentElement.dataset.chatHost === 'desktop',
  );
  const session = useChatSession(connection);
  return (
    <ChatErrorBoundary>
      {session ? (
        <ChatView {...session} keywordNavigation={keywordNavigation} mobileWeb={mobileWeb} />
      ) : (
        <div role="status">{commonText('connecting')}</div>
      )}
    </ChatErrorBoundary>
  );
}
export function ChatView(view: ChatViewProps) {
  const { state, runtime, bridge, mobileWeb } = view;
  useModel(state);
  const homeChat =
    location.protocol === 'beings:' && new URLSearchParams(location.search).has('home_session');
  const toastHosted = state.toastHosted || (parent !== window && location.protocol === 'beings:');
  const [connectionNotice, setConnectionNotice] = useState('');
  useEffect(() => {
    // Embedded chat sends connection notices to the shell's single toast.
    if (toastHosted) return;
    setConnectionNotice(state.banner);
    if (!state.banner) return;
    const timer = setTimeout(() => setConnectionNotice(''), 6000);
    return () => clearTimeout(timer);
  }, [state.banner, toastHosted]);
  const { viewport, narrow, nativeTouch } = useChatViewport(mobileWeb);
  const workState =
    state.workSplits?.sceneId === state.currentScene.sceneId ? state.workSplits : undefined;
  const progress = workState?.progress;
  const timelineItems = replyBubbles(
    sceneItems(
      withScheduling(
        state.items.filter((item) => item.kind !== 'message' || !item.queued),
        state.sceneTasks,
        state.currentScene,
        progress,
      ),
      state.historyScope,
      state.currentScene,
      state.showSbsMessages,
    ),
  );
  const workRows = useMemo(
    () => workProgressRows(progress, state.sceneTasks, state.currentScene.sceneId),
    [progress, state.sceneTasks, state.currentScene.sceneId],
  );
  const workContext =
    progress?.records.length || progress?.targets.length || workRows.length
      ? currentWorkContext(
          progress ?? { records: [], targets: [] },
          state.items,
          state.currentScene.sceneId,
        )
      : undefined;
  const contextual =
    workContext &&
    (workContext.record || workContext.stepIds?.length || workContext.id.startsWith('goal_'));

  const workUnavailable =
    workState?.unavailable || state.connection === 'offline' || state.connection === 'reconnecting';
  const historyWindow = useHistoryWindow(
    state.historyLoading ? [] : placeReplyActivity(timelineItems),
    JSON.stringify([state.historyScope, state.currentScene.sceneId, state.showSbsMessages]),
    (before) => runtime.loadOlderHistory(before),
  );
  const groupedMessages = groupVisibleMessages(historyWindow.items);
  const { visibleItems, visibleTimeline } = groupedMessages;
  const historyEndpoint = useMemo(
    () => new URLSearchParams(location.search).get('history_scope') || '',
    [],
  );
  const workCardKey = JSON.stringify([
    historyEndpoint,
    state.currentScene.sceneId,
    contextual ? workContext?.id : 'activity',
  ]);
  const historyStorageScope =
    new URLSearchParams(location.search).get('chat_cache_scope') ||
    historyEndpoint ||
    location.origin;
  const surfaceTimeline = useRef(new SurfaceTimeline());
  const surfaceScope = (sceneId?: string) =>
    JSON.stringify([historyStorageScope, state.soul.being_id || state.name, sceneId || 'global']);
  const surfaceBlocks = surfaceTimeline.current.build(
    visibleItems
      .filter((item): item is Message => item.kind === 'message' && item.role === 'being')
      .map((item) => ({
        id: item.id,
        identity: String(item.historySeq ?? item.id),
        scope: surfaceScope(item.sceneId),
        text: splitSchedulingHint(item.text).text,
        streaming: item.streaming,
      })),
  );
  const surfaceContext = useMemo(() => ({ blocks: surfaceBlocks }), [surfaceBlocks]);
  const currentSceneName = sceneName(state.currentScene, state.currentScene, state.sceneNames);
  const layout = useChatLayout(visibleItems);
  const { chatApp, messages, composer, composerArea, messageElements, reader } = layout;
  const { scrollLock, releaseAnchor } = reader;
  const bindings = useShortcutBindings();
  const quoteKeys = shortcutKeys('quote', bindings);
  const { dragging, dropHandlers } = useFileDrop(
    JSON.stringify([state.currentScene.sceneId, state.historyScope]),
    (files) => runtime.handleFiles(files),
    !homeChat,
  );
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const messageMenu = useMessageMenu(
    bridge.copyText,
    JSON.stringify([state.currentScene.sceneId, state.historyScope]),
  );
  const { selection, setSelection, addToChat } = useMessageSelection(
    messages,
    composer,
    nativeTouch,
  );
  const { pendingReveal, changeScope, highlighted, setHighlighted } = useHistoryNavigation(
    view,
    layout,
    historyWindow,
    timelineItems,
    () => setSelection(null),
  );
  useChatShortcuts(
    bridge,
    !contextMenuOpen && !messageMenu.isOpen && !nativeTouch ? selection?.text : undefined,
    addToChat,
  );
  const {
    floating,
    panel,
    setPanel,
    panelReturnsToSettings,
    readingSize,
    topInset,
    showReasoning,
    close,
  } = useChatBridge(view, layout, pendingReveal, changeScope);
  const openPlace = useCallback(
    (target: PlaceTarget, inPopup = false) => {
      bridge.send({ type: 'beings:open-place', ...target, fromFloatingComposer: inPopup });
    },
    [bridge],
  );
  const [peek, setPeek] = useState<{ id: string; sceneId?: string }>();
  const peekTask =
    peek && peek.sceneId === state.currentScene.sceneId
      ? progress?.targets.find((row) => row.id === peek.id)
      : undefined;
  const openFromFlow = useMemoizedFn((target: PlaceTarget) => {
    if (
      !state.workPluginActive &&
      target.view === 'work' &&
      !target.resultId &&
      target.id &&
      progress?.targets.some((row) => row.id === target.id)
    )
      setPeek({ id: target.id, sceneId: state.currentScene.sceneId });
    else openPlace(target);
  });
  const continueWork = (title: string, id: string) => {
    if (!composerWorkReferences(state.draft).some((reference) => reference.id === id)) {
      state.appendDraft(
        workDraftLink(title, id, isWorkProjectId(id) ? { kind: 'project' } : { kind: 'read' }),
      );
    }
    setPeek(undefined);
    requestAnimationFrame(() => {
      if (!composerArea.current?.contains(document.activeElement)) composer.current?.focus();
    });
  };
  const [showIntelligentUI, setShowIntelligentUI] = useState(false);
  const [uiExample, setUIExample] = useState<UIExampleId>('bicycle');
  const openExamples = (inPopup = false) => {
    if (parent !== window && location.protocol === 'beings:') {
      bridge.send({ type: 'beings:ui-examples-open', fromFloatingComposer: inPopup });
    } else setShowIntelligentUI(true);
  };
  const closeExamples = () => {
    setShowIntelligentUI(false);
    requestAnimationFrame(() => composer.current?.focus());
  };
  return (
    <SurfaceContext.Provider value={surfaceContext}>
      <ChatTooltipGroup>
        <CodeClipboard.Provider value={bridge.copyText}>
          <WorkTaskTitles.Provider value={bridge.loadWorkTitles}>
            <ConnectorResourceAction.Provider
              value={
                location.protocol === 'beings:' && parent !== window
                  ? chatConnectorResources
                  : undefined
              }
            >
              <HomeFileAction.Provider
                value={
                  location.protocol === 'beings:' && parent !== window
                    ? requestHomeFilePreview
                    : undefined
                }
              >
                <LocalFileAction.Provider
                  value={
                    location.protocol === 'beings:' && parent !== window
                      ? requestLocalFilePreview
                      : undefined
                  }
                >
                  <div
                    className={`chat-root${parent === window ? ' standalone-chat' : ''}${showIntelligentUI ? ' has-ui-examples' : ''}`}
                    style={
                      {
                        '--reading-size': `${readingSize}px`,
                        '--chat-top-inset': `${topInset}px`,
                        '--app-height': viewport ? `${viewport.height}px` : undefined,
                        '--app-offset': viewport ? `${viewport.offset}px` : undefined,
                      } as CSSProperties
                    }
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        setSelection(null);
                        if (panel) close();
                      }
                    }}
                    {...dropHandlers}
                    onPaste={(event) => {
                      const files = [...event.clipboardData.items]
                        .filter((item) => item.kind === 'file')
                        .map((item) => item.getAsFile())
                        .filter((file): file is File => !!file);
                      if (files.length && !homeChat) {
                        event.preventDefault();
                        runtime.handleFiles(files);
                      }
                    }}
                  >
                    {!mobileWeb && <TemperatureGlow items={visibleItems} />}
                    <div id="drop-zone" className={dragging ? 'active' : ''}>
                      {t('dropToAddAttachments')}
                    </div>
                    <div
                      id="app"
                      ref={chatApp}
                      inert={(nativeTouch && panel === 'model') || (showIntelligentUI && narrow)}
                    >
                      <ChatHeader
                        view={view}
                        homeChat={homeChat}
                        currentSceneName={currentSceneName}
                        changeScope={changeScope}
                        setPanel={setPanel}
                      />
                      {workContext !== null && (workContext || workRows.length > 0) && (
                        <WorkRunDock
                          key={workCardKey}
                          contextId={workContext?.id || ''}
                          messageId={workContext?.messageId}
                          stepIds={workContext?.stepIds}
                          record={workContext?.record}
                          cardKey={workCardKey}
                          progress={progress ?? { records: [], targets: [] }}
                          activityRows={contextual ? [] : workRows}
                          unavailable={workUnavailable}
                          refresh={() =>
                            bridge.send({
                              type: 'beings:work-progress-refresh',
                              sceneId: state.currentScene.sceneId,
                            })
                          }
                          intervene={(id) => openFromFlow({ view: 'work', id })}
                          open={(id) => openPlace({ view: 'work', id })}
                          discuss={continueWork}
                        />
                      )}
                      <MessageViewport
                        view={view}
                        container={messages}
                        reader={reader}
                        historyWindow={historyWindow}
                        visibleItems={visibleItems}
                        currentSceneName={currentSceneName}
                        homeChat={homeChat}
                        clearSelection={() => setSelection(null)}
                        showAllScenes={() => changeScope('all')}
                      >
                        <ChatMessages
                          view={view}
                          timelineItems={timelineItems}
                          messages={groupedMessages}
                          historyEndpoint={historyEndpoint}
                          historyStorageScope={historyStorageScope}
                          messageElements={messageElements}
                          messageMenu={messageMenu}
                          composer={composer}
                          reader={reader}
                          highlighted={highlighted}
                          showReasoning={showReasoning}
                          openFromFlow={openFromFlow}
                        />
                      </MessageViewport>
                      {peekTask && (
                        <WorkTaskPreview
                          key={peekTask.id}
                          task={peekTask}
                          unavailable={workUnavailable}
                          answerQuestion={(questionId, action, answer) =>
                            bridge.submitWorkDecision(peekTask.id, {
                              kind: 'answer',
                              questionId,
                              action,
                              answer,
                            })
                          }
                          acceptDelivery={(resultId) =>
                            bridge.submitWorkDecision(peekTask.id, {
                              kind: 'accept',
                              resultId,
                              expectedVersion: peekTask.currentPlanVersion ?? 1,
                            })
                          }
                          close={() => setPeek(undefined)}
                          send={(message, onAdmission) => {
                            releaseAnchor();
                            scrollLock.current = true;
                            void runtime.send(
                              `${workDraftLink(peekTask.title, peekTask.id, { kind: 'continue' })} ${message}`,
                              [],
                              { preserveComposer: true, onAdmission },
                            );
                          }}
                          openWork={(id) => {
                            setPeek(undefined);
                            openPlace({ view: 'work', id });
                          }}
                          openDelivery={(resultId) => {
                            setPeek(undefined);
                            openPlace({ view: 'work', id: peekTask.id, resultId });
                          }}
                          discuss={() => continueWork(peekTask.title, peekTask.id)}
                          openSource={
                            peekTask.chatSource
                              ? async () => {
                                  const source = peekTask.chatSource!;
                                  if (source.sceneId !== state.currentScene.sceneId) {
                                    bridge.send({
                                      type: 'beings:work-source',
                                      itemId: peekTask.id,
                                    });
                                    setPeek(undefined);
                                    return;
                                  }
                                  const found = await runtime.loadHistoryTarget(
                                    source.seq,
                                    source.sceneId,
                                  );
                                  if (!found) throw new Error(t('couldNotLocateTheTaskSource'));
                                  pendingReveal.current = {
                                    seq: source.seq,
                                    sceneId: source.sceneId,
                                  };
                                  setPeek(undefined);
                                }
                              : undefined
                          }
                        />
                      )}
                      {!toastHosted && <Toast message={connectionNotice} />}
                      <ChatIndex
                        items={visibleTimeline.map((item) =>
                          item.kind === 'message' && hasAttachmentMessage(item)
                            ? { ...item, text: originalMessageText(item) || t('attachmentMessage') }
                            : item,
                        )}
                        container={messages}
                        elements={messageElements}
                        scrollLock={scrollLock}
                        clearAnchor={releaseAnchor}
                        highlight={setHighlighted}
                      />
                      <ComposerDock
                        view={view}
                        layout={layout}
                        floating={floating}
                        homeChat={homeChat}
                        progress={progress}
                        bindings={bindings}
                        toLatest={historyWindow.toLatest}
                        openPlace={openPlace}
                        openFromFlow={openFromFlow}
                        openExamples={openExamples}
                      />
                    </div>
                    {showIntelligentUI && (
                      <IntelligentUIExamples
                        example={uiExample}
                        overlay={narrow}
                        onSelect={setUIExample}
                        onClose={closeExamples}
                        onContinue={(text) => {
                          state.draft = text;
                          state.changed();
                          closeExamples();
                        }}
                      />
                    )}
                    <ChatSettings
                      mobilePage={nativeTouch}
                      state={state}
                      runtime={runtime}
                      open={panel === 'model'}
                      close={close}
                      back={
                        panelReturnsToSettings
                          ? () => bridge.send({ type: 'beings:return-settings' })
                          : undefined
                      }
                    />
                    <ChatInfoPanels state={state} panel={panel} close={close} />
                    {messageMenu.menu}
                    {!nativeTouch && (
                      <EditContextMenu
                        appearance="chat"
                        edit={bridge.edit}
                        onOpenChange={setContextMenuOpen}
                      />
                    )}
                    <button
                      id="scene-selection-action"
                      type="button"
                      hidden={!selection || contextMenuOpen || messageMenu.isOpen || nativeTouch}
                      style={selection ? { left: selection.left, top: selection.top } : undefined}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        if (selection) addToChat(selection.text);
                      }}
                      aria-keyshortcuts={shortcutAria(quoteKeys)}
                    >
                      {t('addToChat')}{' '}
                      {quoteKeys[0] && <kbd aria-hidden="true">{shortcutLabel(quoteKeys[0])}</kbd>}
                    </button>
                  </div>
                </LocalFileAction.Provider>
              </HomeFileAction.Provider>
            </ConnectorResourceAction.Provider>
          </WorkTaskTitles.Provider>
        </CodeClipboard.Provider>
      </ChatTooltipGroup>
    </SurfaceContext.Provider>
  );
}
