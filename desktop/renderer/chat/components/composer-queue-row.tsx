import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChatActionTooltip } from '../../shared/components/chat-action-tooltip';
import { ErrorIndicator } from '../../shared/components/error-indicator';
import { Icon } from '../../shared/icons/icon';
import { attachmentContentURL } from '../attachments/services/view';
import type { Message } from '../models/chat';
import { ComposerQueueContent } from './composer-queue-content';
import { hasAttachmentMessage, isPreviewImage, originalMessageText } from './message-content';

export function canEditQueuedMessage(item: Message) {
  return (!item.queuePhase || item.queuePhase === 'queued') && !hasAttachmentMessage(item) && !!item.editQueued;
}

export function QueueRow({ item, index, reorderable, allowInterrupt, onEdit }: {
  item: Message; index: number; reorderable: boolean; allowInterrupt: boolean;
  onEdit?: (item: Message) => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id, disabled: { draggable: !reorderable, droppable: !reorderable } });
  const status = item.queueNotice || (item.queuePhase === 'preparing' ? '正在处理附件' : item.queuePhase === 'sending' ? '正在发送' : '');
  const failed = (item.queueNotice && item.queueNoticeTone === 'error') || item.queuePhase === 'failed' || !!item.retry;
  const unconfirmed = item.queuePhase === 'sending' && !!item.queueNotice;
  const working = !failed && !unconfirmed && (item.queuePhase === 'preparing' || item.queuePhase === 'sending');
  const parts = item.attachmentViews?.flatMap(view => view.parts.filter(part => part.type === 'attachment')) ?? [];
  const files = item.attachmentUploads?.length ? item.attachmentUploads : parts;
  const fileNames = files.map(file => file.name);
  const imageCount = files.filter(file => isPreviewImage(file.mime)).length;
  const imageUpload = item.attachmentUploads?.find(file => isPreviewImage(file.mime));
  const imagePart = parts.find(part => isPreviewImage(part.mime));
  let attachmentProgress = '';
  if (working && item.queuePhase === 'preparing') {
    const upload = !parts.length && item.attachmentUploads?.find(file => file.progress?.phase !== 'complete');
    const parse = parts.find(part => !['ready', 'failed', 'unavailable'].includes(part.parse_status));
    if (upload) {
      const progress = upload.progress;
      const total = progress?.total || upload.size;
      attachmentProgress = progress?.phase === 'confirming' ? '确认中'
        : progress?.phase === 'uploading' && total > 0 ? `上传 ${Math.min(99, Math.floor(progress.loaded / total * 100))}%` : '上传中';
    } else if (parse || (!parts.length && files.length)) {
      attachmentProgress = parse?.progress?.total ? `解析 ${parse.progress.completed}/${parse.progress.total}` : '解析中';
    }
  }
  const text = originalMessageText(item).trim();
  const label = text.replace(/\s+/g, ' ') || (imageCount ? `${imageCount} 张图片` : fileNames.join('、'));
  return <div ref={setNodeRef} className={`composer-queue-item${isDragging ? ' dragging' : ''}`} role="listitem"
    aria-label={[label, ...fileNames.filter(name => !label.includes(name))].filter(Boolean).join('，') || undefined}
    style={{ transform: CSS.Translate.toString(transform), transition }}
    data-queue-id={item.id} data-queue-dragging={isDragging || undefined} data-working={working || undefined}>
    {reorderable ? <button ref={setActivatorNodeRef} className="composer-queue-drag-handle" type="button"
      aria-label={`调整顺序：${label}`} {...attributes} {...listeners}>
      <Icon name="chat-grip" width="14" height="14" />
    </button> : <span className="composer-queue-leading" aria-hidden="true">
      <Icon name={working ? 'chat-busy' : 'chat-queue'} width="14" height="14" />
    </span>}
    <ComposerQueueContent text={text} summary={label} names={fileNames} position={index + 1} dragging={isDragging} progress={attachmentProgress}
      status={status && (failed ? <ErrorIndicator description={status} /> : unconfirmed &&
        <span className="composer-queue-status" role="status" title={status} aria-label={status}>送达未确认</span>)}
      image={imageUpload?.blob ? { blob: imageUpload.blob } : imagePart ? { src: attachmentContentURL(item.attachmentEndpoint || '', imagePart.attachment_id, true) } : undefined} />
    {status && !failed && !unconfirmed && <span className="composer-queue-announcement" role="status">{attachmentProgress || status}</span>}
    <div className="composer-queue-row-actions">
      {item.retry ? <button type="button" className="composer-queue-steer" disabled={item.queueBusy} aria-label={item.retryLabel || '重试'}
        onClick={() => void item.retry?.()}><Icon name="chat-retry" width="14" height="14" />重试</button>
        : allowInterrupt && !working && !unconfirmed && item.canInterruptQueued && <ChatActionTooltip content="发给正在运行的任务">
          <button type="button" className="composer-queue-steer" aria-label="引导"
            onClick={() => void item.interruptQueued?.()}><Icon name="turn-right" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />引导</button>
        </ChatActionTooltip>}
      {!working && !unconfirmed && onEdit && canEditQueuedMessage(item) && <button type="button" data-queue-edit data-warm-tooltip="编辑消息"
        aria-label={`编辑消息：${label}`} disabled={item.queueBusy} onClick={() => onEdit(item)}>
        <Icon name="chat-edit" width="14" height="14" />
      </button>}
      {item.cancelQueued && (item.queuePhase !== 'sending' || !item.queueBusy) && <button type="button"
        data-warm-tooltip={item.queuePhase === 'sending' ? '移除待发记录' : '取消排队'}
        aria-label={`${item.queuePhase === 'sending' ? '移除待发记录' : '取消排队'}：${label}`}
        disabled={item.queueBusy && item.queuePhase !== 'preparing'} onClick={() => item.cancelQueued?.()}>
        <Icon name="chat-close" width="14" height="14" />
      </button>}
    </div>
  </div>;
}
