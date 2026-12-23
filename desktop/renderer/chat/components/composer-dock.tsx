import { createPortal } from 'react-dom';
import { useContext, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../locales/chat';
import { t as feedbackText } from '../../locales/feedback';
import { t as commonText } from '../../shared/locales/common';
import {
  dispatchShortcuts,
  shortcutAria,
  shortcutKeys,
  useKeyboard,
  type useShortcutBindings,
} from '../../shared/shortcuts';
import { ChatFeedback } from '../../shared/components/chat-host';
import { Icon } from '../../shared/icons/icon';
import { EditContextMenu } from '../../shared/components/context-menu';
import { ChatTooltipGroup } from '../../shared/components/chat-action-tooltip';
import type { ComposerHandle } from '../../shared/components/rich-composer';
import {
  isWorkProjectId,
  placeFromURL,
  workDraftReference,
  type PlaceTarget,
} from '../../shared/lib/navigation';
import {
  PendingAttachments,
  useAttachmentPreview,
} from '../attachments/components/pending-attachments';
import type { WorkSceneProgress } from '../../../shared/work/split';
import type { useChatLayout } from '../hooks/use-chat-layout';
import { feedbackCommandDraft, parseComposerCommands } from '../models/composer-commands';
import { composerUITarget } from '../models/composer-ui-target';
import { ChatComposer } from './composer';
import { ComposerAddMenu } from './composer-add-menu';
import { ComputerUseHelp } from './computer-use-help';
import { ComposerQueue, QueueEditActions, useComposerQueue } from './composer-queue';
import { ComposerSend } from './composer-send';
import {
  FloatingComposer,
  type useFloatingComposer,
  summarizeFloatingTurn,
} from './floating-composer';
import type { ChatViewProps } from './messages';
import { JumpToLatest } from './navigation';

// Both input windows edit the same draft, queue and attachment selection.
export function ComposerDock({
  view: { state, runtime, bridge, mobileWeb },
  layout: { composer, composerArea, composerDock, messages, reader, queueSlot },
  floating,
  homeChat,
  progress,
  bindings,
  toLatest,
  openPlace,
  openFromFlow,
  openExamples,
}: {
  view: ChatViewProps;
  layout: ReturnType<typeof useChatLayout>;
  floating: ReturnType<typeof useFloatingComposer>;
  homeChat: boolean;
  progress?: WorkSceneProgress | null;
  bindings: ReturnType<typeof useShortcutBindings>;
  toLatest(): void;
  openPlace(target: PlaceTarget, inPopup?: boolean): void;
  openFromFlow(target: PlaceTarget): void;
  openExamples(inPopup?: boolean): void;
}) {
  const { scrollLock, releaseAnchor } = reader;
  const [floatingAcceptedSend, setFloatingAcceptedSend] = useState(0);
  const [computerHelp, setComputerHelp] = useState<'main' | 'floating' | null>(null);
  const computerUse = state.desktop && !homeChat;
  const floatingDocument = floating.expanded ? floating.popup?.document : undefined;
  const floatingLayout = useCallback(
    (expanded: boolean, height: number) => {
      bridge.send({ type: 'beings:floating-composer-layout', expanded, height });
    },
    [bridge],
  );
  const queue = useComposerQueue(state.items, state.currentScene.sceneId);
  const editingQueued = queue.edit;
  const reference = editingQueued ? undefined : state.composer.reference;
  const snapshot = editingQueued ? undefined : state.intelligentUITargetSnapshot;
  const target = useMemo(() => composerUITarget(snapshot), [snapshot]);
  const targetTitle = target && t('editInterface', { intelligentUITargetTitle: target.title });
  const preview = useAttachmentPreview(state.files, floatingDocument);
  const fileInput = useRef<HTMLInputElement>(null);
  const popupComposer = useRef<ComposerHandle>(null);
  const popupComposerArea = useRef<HTMLDivElement>(null);
  const popupFileInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (floating.expanded) popupComposer.current?.focus();
  }, [floating.expanded]);
  const sendKeys = shortcutKeys('send', bindings),
    queueKeys = shortcutKeys('queue', bindings);
  const hasDraft = !!state.draft.trim() || state.files.length > 0;
  const readingFiles = state.files.some((file) => file.loading);
  const replying = state.streaming && !state.sendingMessageId;
  const canSteer = replying && state.canInterruptQueue && !state.attachmentPending;
  const canChooseFollowUp =
    !state.desktop && !state.files.length && canSteer && hasDraft && !state.stopping;
  const action =
    state.stopping || (!hasDraft && replying)
      ? 'stop'
      : canChooseFollowUp
        ? 'steer'
        : hasDraft && state.sendWillQueue
          ? 'queue'
          : 'send';
  const sendLabel = state.stopping
    ? t('stopping')
    : action === 'stop'
      ? t('stopProcessing')
      : readingFiles
        ? t('readingAttachments')
        : action === 'steer'
          ? t('steer')
          : action === 'queue'
            ? t('queue')
            : t('sendMessage');
  const feedback = state.isMainChat ? state.host?.actions.requestFeedbackDraft : undefined;
  const activeFeedback = useContext(ChatFeedback).replyId;
  function requestFeedback(text: string, inPopup: boolean) {
    releaseAnchor();
    scrollLock.current = true;
    if (activeFeedback) {
      if (!text) state.draft = '';
      state.changed();
      document.getElementById('feedback-description')?.focus();
      return;
    }
    const feedbackDraftId = feedback?.(inPopup);
    if (!feedbackDraftId) return;
    state.draft = '';
    state.composer.reference = undefined;
    state.changed();
    void runtime.send(`/feed ${text || feedbackText('draftRequest')}`, [], {
      feedbackDraftId,
      intelligentUI: false,
      preserveComposer: true,
    });
  }
  function sendDraft(mode?: 'interrupt', inPopup = false) {
    if (state.stopping || readingFiles) return;
    // Use plain message text so queueing, retries and history retain the same quote.
    const text =
      reference?.kind === 'quote'
        ? state.draft.trimEnd() + '\n\n' + reference.text.trim().replace(/^/gm, '> ')
        : state.draft;
    const draft = feedback && feedbackCommandDraft(text);
    if (draft !== undefined) return requestFeedback(draft, inPopup);
    const { commands, rest } = parseComposerCommands(state.draft);
    if (computerUse && commands.includes('computer-use') && !rest.trim()) {
      setComputerHelp(inPopup ? 'floating' : 'main');
      return;
    }
    if (state.desktop && commands.includes('work')) openPlace({ view: 'work' }, inPopup);
    releaseAnchor();
    scrollLock.current = true;
    const floatingInput = inPopup ? popupComposerArea.current : null;
    void runtime.send(text, null, {
      mode,
      onAdmission: floatingInput
        ? (accepted) => {
            if (
              accepted &&
              popupComposerArea.current === floatingInput &&
              !state.draft.trim() &&
              !state.files.length
            ) {
              setFloatingAcceptedSend((count) => count + 1);
            }
          }
        : undefined,
    });
  }
  const composing = useRef(false),
    compositionEnd = useRef(0);
  const handleComposerKey = (event: KeyboardEvent) => {
    const input = event.target as HTMLElement | null;
    if (
      !input?.matches?.('#input:is(textarea:not(:disabled), [contenteditable="true"])') ||
      composing.current ||
      Date.now() - compositionEnd.current < 50 ||
      input.ownerDocument.querySelector('dialog[open]')
    )
      return;
    // Suggestions own their unmodified navigation and confirmation keys.
    if (
      input.hasAttribute('aria-activedescendant') &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey
    )
      return;
    const submit = (queue: boolean) => {
      if (editingQueued) {
        void editingQueued.save();
        return;
      }
      const inPopup = input.ownerDocument !== document;
      if (hasDraft) sendDraft(canChooseFollowUp && !queue ? 'interrupt' : undefined, inPopup);
    };
    dispatchShortcuts(event, {
      send: () => submit(false),
      queue: () => submit(true),
      editQueued: () =>
        !hasDraft && queue.editLast(input.ownerDocument === document ? composer : popupComposer),
    });
  };
  useKeyboard(handleComposerKey);
  useKeyboard((event) => {
    if (floatingDocument) handleComposerKey(event);
  }, floatingDocument ?? null);
  const renderComposer = (inPopup: boolean) => {
    const editor = inPopup ? popupComposer : composer;
    const area = inPopup ? popupComposerArea : composerArea;
    const outbox = !inPopup && queue.items.length > 0 && (
      <ComposerQueue
        items={queue.items}
        saving={editingQueued?.saving}
        allowInterrupt={canSteer && !state.stopping}
        onEdit={editingQueued ? undefined : (item) => queue.begin(item, editor)}
      />
    );
    const chooser = inPopup ? popupFileInput : fileInput;
    return (
      <div id="composer-dock" ref={inPopup ? undefined : composerDock}>
        {!inPopup && !state.historyLoading && (
          <JumpToLatest
            trimHistory={toLatest}
            status={reader}
            container={messages}
            scrollLock={scrollLock}
            clearAnchor={releaseAnchor}
          />
        )}
        {outbox && queueSlot ? createPortal(outbox, queueSlot) : outbox}
        {computerUse && computerHelp === (inPopup ? 'floating' : 'main') && (
          <ComputerUseHelp onClose={() => setComputerHelp(null)} />
        )}
        <ChatTooltipGroup anchorRoot={area}>
          <div
            id="input-area"
            ref={area}
            data-warm-tooltip-scope
            data-queue-editing={editingQueued ? '' : undefined}
            onKeyDown={(event) => {
              if (
                !editingQueued ||
                event.key !== 'Escape' ||
                event.nativeEvent.isComposing ||
                event.keyCode === 229
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              editingQueued.cancel();
            }}
            onWheel={(event) => {
              if (inPopup || event.deltaY >= 0 || !messages.current) return;
              if (event.target instanceof Element && event.target.closest('#pending-files')) return;
              const input =
                event.target instanceof HTMLElement
                  ? (event.target.closest('#input') as HTMLElement | null)
                  : null;
              if (input && input.scrollTop > 0) return;
              event.preventDefault();
              messages.current.scrollBy({ top: event.deltaY, behavior: 'auto' });
            }}
          >
            {reference && (
              <div className="composer-reference">
                <Icon
                  name={reference.kind === 'quote' ? 'chat-reply' : 'chat-edit'}
                  width="14"
                  height="14"
                />
                <details key={reference.text}>
                  <summary>
                    {reference.kind === 'quote' ? t('quoteReply') : t('editAsNew')}
                    {' · '}
                    {reference.text.slice(0, 160)}
                  </summary>
                  <p>{reference.text}</p>
                </details>
                <button
                  type="button"
                  aria-label={reference.kind === 'quote' ? t('removeQuote') : t('cancelEditAsNew')}
                  onClick={() => {
                    if (reference.kind === 'edit') state.draft = '';
                    state.composer.reference = undefined;
                    state.changed();
                    requestAnimationFrame(() => editor.current?.focus());
                  }}
                >
                  <Icon name="chat-close" width="14" height="14" />
                </button>
              </div>
            )}
            {target && (
              <div className="iui-context-target" role="status">
                <Icon name="chat-spark" width="16" height="16" />
                <span>
                  <span title={targetTitle}>{targetTitle}</span>
                  {target.selection && (
                    <span data-ui-selection="" title={target.selection}>
                      {target.selection}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  aria-label={t('cancelInterfaceEditsForThisMessage')}
                  data-warm-tooltip={t('cancelInterfaceEditsForThisMessage')}
                  onClick={() => {
                    state.setIntelligentUIForMessage(false);
                    editor.current?.focus();
                  }}
                >
                  <Icon name="chat-close" width="14" height="14" />
                </button>
              </div>
            )}
            <PendingAttachments
              files={state.files}
              preview={preview}
              hidden={!!editingQueued}
              editor={editor}
              onRemove={(index) => runtime.removePending(index)}
            />
            <div id="input-row">
              {!editingQueued && (
                <ComposerAddMenu
                  state={state}
                  floating={inPopup}
                  computerUse={computerUse}
                  onReturnFocus={inPopup ? () => editor.current?.focus() : undefined}
                  onUpload={homeChat ? undefined : () => chooser.current?.click()}
                  uploadUnavailable={homeChat ? t('uploadsUnavailable') : undefined}
                  onSelect={(command) => {
                    if (command === 'work' && state.desktop) openPlace({ view: 'work' }, inPopup);
                    if (inPopup) editor.current?.focus();
                    else requestAnimationFrame(() => editor.current?.focus());
                  }}
                />
              )}
              <ChatComposer
                state={state}
                computerUse={computerUse}
                onExamples={() => openExamples(inPopup)}
                loadWorkTitles={state.desktop ? bridge.loadWorkTitles : undefined}
                workReference={
                  !inPopup && !editingQueued && state.desktop
                    ? (href) => {
                        const reference = workDraftReference(href);
                        const target = placeFromURL(href);
                        if (!reference || !target) return;
                        const task = progress?.targets.find((row) => row.id === reference.id);
                        const kind =
                          reference.kind === 'result'
                            ? t('resultHeading')
                            : reference.id.startsWith('goal_')
                              ? commonText('goal')
                              : isWorkProjectId(reference.id)
                                ? t('project')
                                : task?.parent
                                  ? t('subtask')
                                  : reference.id.startsWith('work_')
                                    ? commonText('task')
                                    : t('run');
                        return {
                          context: [kind, task?.project, task?.parent, reference.id.slice(-6)]
                            .filter(Boolean)
                            .join(' · '),
                          open: () => openFromFlow(target),
                        };
                      }
                    : undefined
                }
                key={state.currentScene.sceneId || 'global'}
                textareaRef={editor}
                id="input"
                rows={1}
                className={state.queued ? 'queued' : ''}
                placeholder={inPopup ? undefined : t('message')}
                syncDraft={floating.expanded}
                queueEdit={editingQueued}
                disabled={editingQueued?.saving}
                aria-label={editingQueued ? t('editQueuedMessage') : t('messageInput')}
                aria-keyshortcuts={shortcutAria([
                  ...sendKeys,
                  ...queueKeys,
                  'Shift+Enter',
                  ...(editingQueued
                    ? ['Escape']
                    : !hasDraft && queue.items.length
                      ? shortcutKeys('editQueued', bindings)
                      : []),
                ])}
                onCompositionStart={() => {
                  composing.current = true;
                }}
                onCompositionEnd={() => {
                  composing.current = false;
                  compositionEnd.current = Date.now();
                }}
              />
              {!canChooseFollowUp &&
                !inPopup &&
                !editingQueued &&
                hasDraft &&
                replying &&
                !state.stopping && (
                  <button
                    type="button"
                    className="composer-stop-secondary"
                    aria-label={t('stopProcessing')}
                    data-warm-tooltip={t('stopProcessing')}
                    onClick={() => {
                      void runtime.stopCurrentTurn();
                      editor.current?.focus();
                    }}
                  >
                    <Icon name="chat-composer-stop" width="16" height="16" />
                  </button>
                )}
              {editingQueued ? (
                <QueueEditActions edit={editingQueued} shortcut={sendKeys[0]} />
              ) : (
                <ComposerSend
                  label={inPopup && action === 'stop' ? t('sendMessage') : sendLabel}
                  action={inPopup && action === 'stop' ? 'send' : action}
                  mobileWeb={mobileWeb}
                  arrowIcon
                  disabled={
                    state.stopping ||
                    ((inPopup || action !== 'stop') && (!hasDraft || readingFiles))
                  }
                  reading={readingFiles}
                  stopping={!inPopup && state.stopping}
                  keys={sendKeys}
                  alternate={
                    canChooseFollowUp
                      ? {
                          label: t('queue'),
                          keys: queueKeys,
                          run: () => {
                            sendDraft(undefined, inPopup);
                            editor.current?.focus();
                          },
                        }
                      : undefined
                  }
                  onSubmit={() => {
                    if (action === 'stop') void runtime.stopCurrentTurn();
                    else sendDraft(action === 'steer' ? 'interrupt' : undefined, inPopup);
                    editor.current?.focus();
                  }}
                />
              )}
            </div>
            <input
              ref={chooser}
              type="file"
              id="file-input"
              multiple
              hidden
              onChange={(event) => {
                if (event.target.files) runtime.handleFiles(event.target.files);
                event.target.value = '';
                editor.current?.focus();
              }}
            />
          </div>
        </ChatTooltipGroup>
      </div>
    );
  };

  return (
    <>
      {renderComposer(false)}
      {preview.viewer}
      {floating.popup && (
        <FloatingComposer
          popup={floating.popup}
          expanded={floating.expanded}
          setExpanded={floating.setExpanded}
          hasDraft={hasDraft || !!editingQueued}
          acceptedSend={floatingAcceptedSend}
          placement={floating.placement}
          notice={state.banner || undefined}
          activity={summarizeFloatingTurn(state)}
          onLayout={floatingLayout}
          onFocusWindow={() => bridge.send({ type: 'beings:floating-composer-focus' })}
          onMoveWindow={(dx, dy) => bridge.send({ type: 'beings:floating-composer-move', dx, dy })}
        >
          {floating.expanded && renderComposer(true)}
          {floatingDocument && (
            <EditContextMenu
              appearance="chat"
              edit={bridge.edit}
              ownerDocument={floatingDocument}
              rootSelector=".floating-composer"
            />
          )}
        </FloatingComposer>
      )}
    </>
  );
}
