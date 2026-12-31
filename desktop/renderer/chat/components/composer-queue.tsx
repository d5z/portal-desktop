import { hasBrowserAttachments } from '../../shared/services/attachment-transport';
import { listSeparator } from '../../../shared/i18n';
import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from '@dnd-kit/modifiers';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { shortcutLabel } from '../../shared/shortcuts';
import type { ComposerHandle } from '../../shared/components/rich-composer';
import { CSS } from '@dnd-kit/utilities';
import { ChatActionTooltip, ChatTooltipGroup } from '../../shared/components/chat-action-tooltip';
import { ErrorIndicator } from '../../shared/components/error-indicator';
import { Icon } from '../../shared/icons/icon';
import { attachmentContentURL } from '../attachments/services/view';
import type { ChatItem, Message } from '../models/chat';
import { ComposerQueueContent } from './composer-queue-content';
import { DocumentRecovery } from './document-recovery';
import type { HistoryCache } from '../history/history-cache';
import { hasAttachmentMessage, isPreviewImage, originalMessageText } from './message-content';

type Editor = RefObject<ComposerHandle | null>;
type Draft = { item: Message; text: string; saving: boolean };

// The editor can unmount or change rooms without releasing the durable hold.
export function useComposerQueue(items: readonly ChatItem[], sceneId?: string) {
  const [draft, setDraft] = useState<Draft>();
  const active = useRef<Message | null>(null);
  const focus = useRef<Editor | null>(null);
  const queued = items.filter(
    (item): item is Message =>
      item.kind === 'message' &&
      !!item.queued &&
      item.sceneId === sceneId &&
      (!hasAttachmentMessage(item) || !!item.queuePhase),
  );

  function begin(item: Message, editor: Editor) {
    if (active.current || !item.editQueued) return false;
    active.current = item;
    const text = item.queuedDraft ?? item.text;
    const hold =
      item.queuedDraft === undefined ? item.editQueued(text, 'draft') : Promise.resolve(true);
    void hold.then((saved) => {
      if (active.current !== item) return;
      if (!saved) {
        active.current = null;
        return;
      }
      focus.current = editor;
      setDraft({ item, text, saving: false });
    });
    return true;
  }

  const close = useCallback((item: Message) => {
    if (active.current === item) active.current = null;
    setDraft((previous) => (previous?.item === item ? undefined : previous));
  }, []);

  const current = draft?.item;
  const removed = current && !queued.includes(current);
  useEffect(() => {
    if (current && removed) close(current);
  }, [current, removed, close]);
  useLayoutEffect(
    () => () => {
      active.current = null;
      focus.current = null;
    },
    [sceneId],
  );
  useLayoutEffect(() => {
    if (!draft?.saving) focus.current?.current?.focus();
    if (!current) focus.current = null;
  }, [current, draft?.saving]);

  async function finish({ item, saving }: Draft, text: string) {
    if (saving || !text.trim()) return;
    setDraft((current) => current && { ...current, saving: true });
    if (await item.editQueued?.(text)) close(item);
    else if (active.current === item)
      setDraft((current) => current && { ...current, saving: false });
  }

  const edit =
    draft && !removed
      ? {
          ...draft,
          onChange(text: string) {
            if (draft.saving) return;
            void draft.item.editQueued?.(text, 'draft');
            setDraft((previous) =>
              previous?.item === draft.item && !previous.saving ? { ...previous, text } : previous,
            );
          },
          cancel() {
            void finish(draft, draft.item.text);
          },
          save() {
            return finish(draft, draft.text);
          },
        }
      : undefined;

  return {
    items: current ? queued.filter((item) => item !== current) : queued,
    edit,
    begin,
    editLast(editor: Editor) {
      const last = queued.at(-1);
      return !!last && !last.queueBusy && canEditQueuedMessage(last) && begin(last, editor);
    },
  };
}

export function ComposerQueue({
  hint,
  items,
  cache,
  showFileCards,
  saving,
  allowInterrupt,
  onEdit,
}: {
  hint: string;
  items: Message[];
  cache?: HistoryCache;
  showFileCards: boolean;
  saving?: boolean;
  allowInterrupt: boolean;
  onEdit?: (item: Message) => void;
}) {
  const tooltipRoot = useRef<HTMLDivElement>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const writing =
    saving ||
    items.some(
      (item) => item.queueBusy || item.queuePhase === 'sending' || item.queuePhase === 'preparing',
    );
  const sortable = writing
    ? []
    : items.filter(
        (item) => item.reorderQueued && (!item.queuePhase || item.queuePhase === 'queued'),
      );
  const ids = sortable.length > 1 ? sortable.map((item) => item.id) : [];

  return (
    <ChatTooltipGroup anchorRoot={tooltipRoot}>
      <div ref={tooltipRoot} className="composer-queue-wrap" data-warm-tooltip-scope>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[restrictToVerticalAxis, restrictToFirstScrollableAncestor]}
          accessibility={{ screenReaderInstructions: { draggable: t('reorderInstructions') } }}
          onDragEnd={({ active, over }) => {
            if (over && active.id !== over.id && ids.includes(String(over.id))) {
              void sortable.find((item) => item.id === active.id)?.reorderQueued?.(String(over.id));
            }
          }}
        >
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <div
              className="composer-queue"
              role="list"
              aria-label={t('outboxCount', { length: items.length })}
            >
              {items.map((item, index) => (
                <QueueRow
                  hint={hint}
                  key={item.id}
                  item={item}
                  cache={cache}
                  showFileCards={showFileCards}
                  index={index}
                  reorderable={ids.includes(item.id)}
                  allowInterrupt={allowInterrupt}
                  onEdit={onEdit}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      </div>
    </ChatTooltipGroup>
  );
}

export function QueueEditActions({
  edit,
  shortcut,
}: {
  edit: NonNullable<ReturnType<typeof useComposerQueue>['edit']>;
  shortcut?: string;
}) {
  const { item, text, saving, save } = edit;
  return (
    <div className="composer-queue-edit-actions">
      {item.queueNoticeTone === 'error' && item.queueNotice && (
        <ErrorIndicator description={item.queueNotice} />
      )}
      {item.cancelQueued && (
        <button
          type="button"
          className="btn-icon"
          aria-label={t('cancelQueuedMessage')}
          data-warm-tooltip={t('cancelQueuedMessage')}
          disabled={saving || item.queueBusy}
          onClick={() => item.cancelQueued?.()}
        >
          <Icon name="chat-close" width="16" height="16" />
        </button>
      )}
      <button
        type="button"
        className="btn-icon"
        data-queue-save
        aria-busy={saving}
        aria-label={saving ? t('savingChanges') : t('saveChanges')}
        data-warm-tooltip={t('saveChanges')}
        data-warm-tooltip-shortcut={shortcut && shortcutLabel(shortcut)}
        disabled={saving || !text.trim()}
        onClick={() => void save()}
      >
        <Icon name={saving ? 'chat-busy' : 'chat-check'} width="18" height="18" />
      </button>
    </div>
  );
}

function canEditQueuedMessage(item: Message) {
  return (
    (!item.queuePhase || item.queuePhase === 'queued') &&
    !hasAttachmentMessage(item) &&
    !!item.editQueued
  );
}

function QueueRow({
  hint,
  item,
  cache,
  showFileCards,
  index,
  reorderable,
  allowInterrupt,
  onEdit,
}: {
  hint: string;
  item: Message;
  cache?: HistoryCache;
  showFileCards: boolean;
  index: number;
  reorderable: boolean;
  allowInterrupt: boolean;
  onEdit?: (item: Message) => void;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id, disabled: { draggable: !reorderable, droppable: !reorderable } });
  const paused = item.queuedDraft !== undefined;
  const recovery = item.queuedFileRecovery;
  const status = item.reorderFailed
    ? t('reorderError')
    : item.queueNotice ||
      (paused
        ? t('resumeQueueEdit')
        : item.queuePhase === 'preparing'
          ? t('processingAttachments')
          : item.queuePhase === 'sending'
            ? t('sendingMessage')
            : '');
  const failed =
    item.reorderFailed ||
    (item.queueNotice && item.queueNoticeTone === 'error') ||
    item.queuePhase === 'failed' ||
    !!item.retry;
  const unconfirmed = item.queuePhase === 'sending' && !!item.queueNotice;
  const localNames =
    (unconfirmed || failed) && item.documentSync ? item.localDocumentNames : undefined;
  const working =
    !failed && !unconfirmed && (item.queuePhase === 'preparing' || item.queuePhase === 'sending');
  const parts =
    item.attachmentViews?.flatMap((view) =>
      view.parts.filter((part) => part.type === 'attachment'),
    ) ?? [];
  const files = item.attachmentUploads?.length ? item.attachmentUploads : parts;
  const fileNames = files.map((file) => file.name);
  const imageCount = files.filter((file) => isPreviewImage(file.mime)).length;
  const imageUpload = item.attachmentUploads?.find((file) => isPreviewImage(file.mime));
  const imagePart = parts.find((part) => isPreviewImage(part.mime));
  let attachmentProgress = '';
  if (working && item.queuePhase === 'preparing') {
    const uploads = item.attachmentUploads?.filter(
      (file) => !file.direct && file.progress?.phase !== 'local',
    );
    const upload = !parts.length && uploads?.find((file) => file.progress?.phase !== 'complete');
    const parse = parts.find(
      (part) => !['ready', 'failed', 'unavailable'].includes(part.parse_status),
    );
    if (upload) {
      const progress = upload.progress;
      const total = progress?.total || upload.size;
      attachmentProgress =
        progress?.phase === 'confirming'
          ? t('confirming')
          : progress?.phase === 'uploading' && total > 0
            ? t('uploadingValue', {
                value: Math.min(99, Math.floor((progress.loaded / total) * 100)),
              })
            : t('uploading');
    } else if (parse || (!parts.length && uploads?.length)) {
      attachmentProgress = parse?.progress?.total
        ? t('parsingCompletedTotal', {
            completed: parse.progress.completed,
            total: parse.progress.total,
          })
        : t('parsing');
    }
  }
  const desktop =
    hasBrowserAttachments('write') ||
    (typeof document !== 'undefined' && document.documentElement.dataset.chatHost === 'desktop');
  const text = originalMessageText(item).trim();
  const label =
    text.replace(/\s+/g, ' ') ||
    (imageCount ? t('imageCount', { imageCount }) : fileNames.join(listSeparator));
  return (
    <div
      ref={setNodeRef}
      className={`composer-queue-item${isDragging ? ' dragging' : ''}`}
      role="listitem"
      aria-label={
        [label, ...fileNames.filter((name) => !label.includes(name))]
          .filter(Boolean)
          .join(listSeparator) || undefined
      }
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-queue-id={item.id}
      data-delivery={
        failed ? 'failed' : unconfirmed ? 'unconfirmed' : working ? 'sending' : 'queued'
      }
      data-queue-dragging={isDragging || undefined}
      data-working={working || undefined}
    >
      {reorderable ? (
        <button
          ref={setActivatorNodeRef}
          className="composer-queue-drag-handle"
          type="button"
          aria-label={t('reorderLabel', { label })}
          {...attributes}
          {...listeners}
        >
          <Icon name="chat-grip" width="14" height="14" />
        </button>
      ) : (
        <span className="composer-queue-leading" aria-hidden="true">
          <Icon name={working ? 'chat-busy' : 'chat-queue'} width="14" height="14" />
        </span>
      )}
      <ComposerQueueContent
        text={text}
        summary={label}
        names={fileNames}
        documents={
          showFileCards
            ? files.filter((file) => !isPreviewImage(file.mime)).filter((_, i) => !localNames?.[i])
            : []
        }
        position={index + 1}
        dragging={isDragging}
        progress={desktop && !failed && !unconfirmed ? undefined : attachmentProgress}
        status={
          !recovery &&
          status &&
          (failed ? (
            <ErrorIndicator description={status} />
          ) : (
            ((unconfirmed && !desktop) || paused || item.resumeQueued) && (
              <span
                className="composer-queue-status"
                role="status"
                title={status}
                aria-label={status}
              >
                {paused
                  ? t('resumeQueueEdit')
                  : item.resumeQueued
                    ? status
                    : t('deliveryUnconfirmed')}
              </span>
            )
          ))
        }
        image={
          imageUpload?.blob
            ? { blob: imageUpload.blob }
            : imagePart && !hasBrowserAttachments()
              ? {
                  src: attachmentContentURL(
                    item.attachmentEndpoint || '',
                    imagePart.attachment_id,
                    true,
                  ),
                }
              : undefined
        }
      />
      {!desktop && status && !failed && !unconfirmed && !paused && !item.resumeQueued && (
        <span className="composer-queue-announcement" role="status">
          {attachmentProgress || status}
        </span>
      )}
      <div className="composer-queue-row-actions">
        {recovery && (
          <span
            className={recovery.replace ? 'composer-queue-notice' : 'queue-delivery'}
            role={recovery.replace ? 'alert' : 'status'}
          >
            {status}
          </span>
        )}
        {recovery?.replace && (
          <button
            type="button"
            className="composer-queue-steer"
            disabled={item.queueBusy}
            onClick={() => {
              const picker = document.createElement('input');
              picker.type = 'file';
              picker.onchange = () => {
                const file = picker.files?.[0];
                if (file) void recovery.replace?.(file);
              };
              picker.click();
            }}
          >
            {t('chooseQueuedFile')}
          </button>
        )}
        {desktop && unconfirmed && (
          <small className="queue-delivery" role="status" title={status}>
            {item.attachmentUploads?.length ? status : t('deliveryUnconfirmed')}
          </small>
        )}
        {desktop && !recovery && !unconfirmed && !paused && !item.resumeQueued && (
          <small className="queue-delivery" role="status">
            <Icon
              name={failed ? 'chat-error' : working ? 'chat-busy' : 'chat-clock'}
              width="14"
              height="14"
            />
            {failed ? t('sendFailed') : attachmentProgress || status || hint}
            {failed && item.queueHttpStatus && ` · HTTP ${item.queueHttpStatus}`}
          </small>
        )}
        {item.reviewQueued && (
          <button
            type="button"
            className="composer-queue-steer"
            disabled={item.queueBusy}
            onClick={() => void item.reviewQueued?.()}
          >
            {item.queueBusy ? t('checkingSubmission') : t('checkAgain')}
          </button>
        )}
        {item.resumeQueued ? (
          <button
            type="button"
            className="composer-queue-steer"
            disabled={item.queueBusy || paused}
            onClick={() => void item.resumeQueued?.()}
          >
            {t('resumeSending')}
          </button>
        ) : item.retry ? (
          <button
            type="button"
            className="composer-queue-steer"
            disabled={item.queueBusy}
            aria-label={item.retryLabel || commonText('retry')}
            onClick={() => void item.retry?.()}
          >
            <Icon name="chat-retry" width="14" height="14" />
            {item.queueHttpStatus ? item.retryLabel : commonText('retry')}
          </button>
        ) : (
          allowInterrupt &&
          !working &&
          !unconfirmed &&
          item.canInterruptQueued && (
            <ChatActionTooltip content={t('sendToRunningTask')}>
              <button
                type="button"
                className="composer-queue-steer"
                aria-label={desktop ? t('readNow') : t('steer')}
                onClick={() => void item.interruptQueued?.()}
              >
                <Icon
                  name="turn-right"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {desktop ? t('readNow') : t('steer')}
              </button>
            </ChatActionTooltip>
          )
        )}
        {!working && !unconfirmed && onEdit && canEditQueuedMessage(item) && (
          <button
            type="button"
            data-queue-edit
            data-warm-tooltip={t('editMessage')}
            aria-label={t('editMessageLabel', { label })}
            disabled={item.queueBusy}
            onClick={() => onEdit(item)}
          >
            <Icon name="chat-edit" width="14" height="14" />
          </button>
        )}
        {item.cancelQueued && (item.queuePhase !== 'sending' || !item.queueBusy) && (
          <button
            type="button"
            data-warm-tooltip={
              item.queuePhase === 'sending' ? t('removeQueuedEntry') : t('cancelQueuedMessage')
            }
            aria-label={t('queueAction', {
              action:
                item.queuePhase === 'sending' ? t('removeQueuedEntry') : t('cancelQueuedMessage'),
              label,
            })}
            disabled={item.queueBusy && item.queuePhase !== 'preparing'}
            onClick={() => item.cancelQueued?.()}
          >
            <Icon name="chat-close" width="14" height="14" />
          </button>
        )}
      </div>
      {localNames && item.attachmentRef && (
        <div className="composer-queue-recovery">
          <DocumentRecovery
            names={localNames}
            sync={item.documentSync}
            delivery={unconfirmed ? 'unknown' : 'failed'}
            scene={item.sceneId ?? ''}
            reference={item.attachmentRef}
            endpoint={item.attachmentEndpoint ?? ''}
            cache={cache}
          />
        </div>
      )}
    </div>
  );
}
