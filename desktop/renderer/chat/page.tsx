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
import { HomeFilePreview } from '../shared/components/being-file-cover';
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
import { SurfaceContext } from '../shared/intelligent-ui/surface-view';
import { SurfaceTimeline } from '../shared/intelligent-ui/surfaces';
import type { IntelligentUIExamples, UIExampleId } from './components/intelligent-ui-examples';
import { WorkRunDock } from './components/work-run-dock';
import { WorkTaskPreview } from './components/work-task-preview';
import { isWorkProjectId, workDraftLink, type PlaceTarget } from '../shared/lib/navigation';
import { runLabels, workDockStepIds, workProgressRows } from './models/work-progress';
import { currentWorkContext, splitSchedulingHint } from './models/scheduling';
import {
  Component,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { type Message, type RuntimeOptions } from './models/chat';
import { sceneName } from './models/scenes';
import { useModel } from '../shared/hooks/use-model';
import { usePointerFocus } from '../shared/hooks/use-pointer-focus';
import { CodeClipboard, WorkTaskTitles } from '../shared/components/markdown';
import { useMessageMenu } from '../shared/components/message-menu';
import { TemperatureGlow, type ChatViewProps } from './components/messages';
import { ChatStatusRow } from '../shared/components/chat-status-row';

import { ChatFlow, useChatFlow } from './components/chat-flow';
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
  host,
  inlineExamples,
  keywordNavigation = true,
  mobileWeb = false,
}: {
  connection?: RuntimeOptions['connection'];
  host?: import('../shared/services/chat-host').ChatHost;
  inlineExamples?: typeof IntelligentUIExamples;
  keywordNavigation?: boolean;
  mobileWeb?: boolean;
} = {}) {
  usePointerFocus(mobileWeb);
  const session = useChatSession(connection, host);
  return (
    <ChatErrorBoundary>
      {session ? (
        <ChatView
          {...session}
          inlineExamples={inlineExamples}
          keywordNavigation={keywordNavigation}
          mobileWeb={mobileWeb}
        />
      ) : (
        <div role="status">{commonText('connecting')}</div>
      )}
    </ChatErrorBoundary>
  );
}
export function ChatView({
  inlineExamples: InlineExamples,
  ...view
}: ChatViewProps & { inlineExamples?: typeof IntelligentUIExamples }) {
  const inheritedConnectorResourceAction = useContext(ConnectorResourceAction);
  const inheritedHomeFileAction = useContext(HomeFileAction);
  const closePreview = useContext(HomeFilePreview)?.closePreview;
  const inheritedLocalFileAction = useContext(LocalFileAction);
  const { state, runtime, bridge, mobileWeb } = view;
  useModel(state);
  // The Web preview lives outside the conversation and survives a room switch.
  useLayoutEffect(() => closePreview, [state.currentScene.sceneId, closePreview]);
  const homeChat = state.desktop
    ? state.params.has('home_session')
    : state.params.has('portal_session');
  const toastHosted = state.toastHosted || (state.embedded && state.desktop);
  const [connectionNotice, setConnectionNotice] = useState('');
  useEffect(() => {
    // Embedded chat sends connection notices to the shell's single toast.
    if (toastHosted) return;
    setConnectionNotice(state.banner);
    if (!state.banner) return;
    const timer = setTimeout(() => setConnectionNotice(''), 6000);
    return () => clearTimeout(timer);
  }, [state.banner, toastHosted]);
  const { viewport, narrow, nativeTouch } = useChatViewport(mobileWeb, !!state.host);
  const lockValue = useRef(true);
  const [following, setFollowing] = useState(true);
  const scrollLock = useMemo(
    () => ({
      get current() {
        return lockValue.current;
      },
      set current(next: boolean) {
        if (lockValue.current === next) return;
        lockValue.current = next;
        setFollowing(next);
      },
    }),
    [],
  );
  const flow = useChatFlow(view, following);
  const { workState, progress, timelineItems, historyWindow, groupedMessages } = flow;
  const statuses = runLabels();
  const workRows = useMemo(
    () => workProgressRows(progress, state.sceneTasks, state.currentScene.sceneId, statuses),
    [progress, state.sceneTasks, state.currentScene.sceneId, statuses],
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
  const { visibleItems, visibleTimeline } = groupedMessages;
  const historyEndpoint = state.params.get('history_scope') || '';
  const workCardKey = JSON.stringify([
    historyEndpoint,
    state.currentScene.sceneId,
    contextual ? workContext?.id : 'activity',
  ]);
  const historyStorageScope =
    state.params.get('chat_cache_scope') || historyEndpoint || location.origin;
  const surfaceTimeline = useRef(new SurfaceTimeline());
  const surfaceBlocks = surfaceTimeline.current.build(
    visibleItems
      .filter((item): item is Message => item.kind === 'message' && item.role === 'being')
      .map((item) => ({
        id: item.id,
        identity: String(item.historySeq ?? item.id),
        scope: state.intelligentUIStorageKey(historyStorageScope, item.sceneId),
        text: splitSchedulingHint(item.text).text,
        streaming: item.streaming,
      })),
  );
  const surfaceContext = useMemo(() => ({ blocks: surfaceBlocks }), [surfaceBlocks]);
  const currentSceneName = sceneName(state.currentScene, state.currentScene, state.sceneNames);
  const layout = useChatLayout(visibleTimeline, scrollLock);
  const { chatApp, messages, composer, composerArea, messageElements, reader } = layout;
  const { releaseAnchor } = reader;
  const bindings = useShortcutBindings();
  const quoteKeys = shortcutKeys('quote', bindings);
  const webHome = homeChat && !state.desktop;
  const [uploadNotice, setUploadNotice] = useState(false);
  useEffect(() => {
    if (!uploadNotice) return;
    const timer = setTimeout(() => setUploadNotice(false), 6000);
    return () => clearTimeout(timer);
  }, [uploadNotice]);
  function receiveFiles(files: FileList | File[]) {
    if (!files.length) return;
    if (webHome) setUploadNotice(true);
    else runtime.handleFiles(files);
  }
  const { dragging, dropHandlers } = useFileDrop(
    JSON.stringify([state.currentScene.sceneId, state.historyScope]),
    receiveFiles,
    !homeChat || webHome,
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
    chatLayout,
    topInset,
    showReasoning,
    close,
  } = useChatBridge(view, layout, pendingReveal, changeScope);
  function openPlace(target: PlaceTarget) {
    bridge.send({ type: 'beings:open-place', ...target });
  }
  const [peek, setPeek] = useState<{ id: string; sceneId?: string }>();
  const peekTask =
    peek && peek.sceneId === state.currentScene.sceneId
      ? progress?.targets.find((row) => row.id === peek.id)
      : undefined;
  const source = peekTask?.chatSource;
  const sourceAvailable = source && state.host?.actions.hasChatSession?.(source.sceneId);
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
  const continueWork = (title: string, id: string, note = '') => {
    const link = composerWorkReferences(state.draft).some((reference) => reference.id === id)
      ? ''
      : workDraftLink(title, id, isWorkProjectId(id) ? { kind: 'project' } : { kind: 'read' });
    const addition = [link, note].filter(Boolean).join('\n\n');
    if (addition && !state.draft.trimEnd().endsWith(`\n\n${addition}`)) state.appendDraft(addition);
    setPeek(undefined);
    requestAnimationFrame(() => {
      if (!composerArea.current?.contains(document.activeElement)) composer.current?.focus();
    });
  };
  const [showIntelligentUI, setShowIntelligentUI] = useState(false);
  const [uiExample, setUIExample] = useState<UIExampleId>('bicycle');
  const openExamples = (inPopup = false) => {
    if (state.host) state.host.actions.openExamples(inPopup);
    else if (InlineExamples) setShowIntelligentUI(true);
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
                state.desktop && state.embedded && !state.host
                  ? chatConnectorResources
                  : inheritedConnectorResourceAction
              }
            >
              <HomeFileAction.Provider
                value={
                  state.desktop && state.embedded && !state.host
                    ? requestHomeFilePreview
                    : inheritedHomeFileAction
                }
              >
                <LocalFileAction.Provider
                  value={
                    state.desktop && state.embedded && !state.host
                      ? requestLocalFilePreview
                      : inheritedLocalFileAction
                  }
                >
                  <div
                    data-chat-layout={chatLayout}
                    className={`chat-root${!state.embedded ? ' standalone-chat' : ''}${showIntelligentUI ? ' has-ui-examples' : ''}`}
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
                        if (panel && panel !== 'being') close();
                      }
                    }}
                    {...dropHandlers}
                    onPaste={(event) => {
                      const files = [...event.clipboardData.items]
                        .filter((item) => item.kind === 'file')
                        .map((item) => item.getAsFile())
                        .filter((file): file is File => !!file);
                      if (files.length && (!homeChat || webHome)) {
                        event.preventDefault();
                        receiveFiles(files);
                      }
                    }}
                  >
                    {!mobileWeb && <TemperatureGlow items={visibleItems} />}
                    <div id="drop-zone" className={dragging ? 'active' : ''}>
                      {webHome ? t('webUploadsUnavailable') : t('dropToAddAttachments')}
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
                          stepIds={workDockStepIds(
                            workContext,
                            progress,
                            workRows,
                            state.currentScene.sceneId,
                          )}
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
                      <ChatFlow
                        view={{
                          ...view,
                          compactActions: nativeTouch && !!viewport && viewport.width <= 760,
                        }}
                        flow={flow}
                        layout={layout}
                        currentSceneName={currentSceneName}
                        homeChat={homeChat}
                        clearSelection={() => setSelection(null)}
                        showAllScenes={() => changeScope('all')}
                        historyEndpoint={historyEndpoint}
                        historyStorageScope={historyStorageScope}
                        messageMenu={messageMenu}
                        highlighted={highlighted}
                        showReasoning={showReasoning}
                        openFromFlow={openFromFlow}
                      />
                      {peekTask && (
                        <WorkTaskPreview
                          key={peekTask.id}
                          task={peekTask}
                          unavailable={workUnavailable}
                          workChoiceSent={state.host?.actions.workChoiceSent}
                          delegateChoice={(requestId) =>
                            bridge.submitWorkDecision(peekTask.id, { kind: 'delegate', requestId })
                          }
                          answerInput={(requestId, answers) =>
                            bridge.submitWorkDecision(peekTask.id, {
                              kind: 'input',
                              requestId,
                              planVersion: peekTask.inputRequest?.planVersion,
                              answers,
                            })
                          }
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
                          discuss={(note) => continueWork(peekTask.title, peekTask.id, note)}
                          openSource={
                            sourceAvailable
                              ? async () => {
                                  if (source.sceneId !== state.currentScene.sceneId) {
                                    bridge.send({
                                      type: 'beings:work-source',
                                      itemId: peekTask.id,
                                      sceneId: state.currentScene.sceneId,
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
                      {!toastHosted && (
                        <Toast
                          message={
                            webHome && uploadNotice ? t('webUploadsUnavailable') : connectionNotice
                          }
                        />
                      )}
                      <ChatIndex
                        items={visibleTimeline}
                        revision={state.historyRevision}
                        container={messages}
                        elements={messageElements}
                        reader={reader}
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
                        openFromFlow={openFromFlow}
                        openExamples={openExamples}
                      />
                    </div>
                    {showIntelligentUI && InlineExamples && (
                      <InlineExamples
                        example={uiExample}
                        overlay={narrow}
                        onSelect={setUIExample}
                        onClose={closeExamples}
                        onContinue={(text) => {
                          state.appendDraft(text);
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
                        allowCopyPath={state.desktop}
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
