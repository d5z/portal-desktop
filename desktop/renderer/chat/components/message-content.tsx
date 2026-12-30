import { DocumentRecovery } from './document-recovery';
import { t as attachmentText } from '../../shared/locales/attachments';
import { hasBrowserAttachments } from '../../shared/services/attachment-transport';
import { chatImageMime, imageMessageId } from '../../../shared/chat/content';
import { localAttachmentMessageId } from '../../../shared/chat/guide';
import type { AttachmentPreviews, HistoryCache } from '../history/history-cache';
import { ChatOverlayRoot } from '../../shared/components/chat-host';
import { RemoteImageGalleryPreview } from '../../shared/components/remote-image';
import { ImageViewer } from '../../shared/components/image-viewer';
import { AttachmentRows, PhotoGrid } from '../../shared/components/attachment-layout';
import { localized, listSeparator } from '../../../shared/i18n';
import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import { AttachmentImageUpload } from '../attachments/components/image-upload';
import { attachmentProcessing } from '../attachments/components/processing';
import { formatBytes } from '../../shared/lib/format-bytes';
import {
  useContext,
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import type { Message } from '../models/chat';
import {
  attachmentMessageReader,
  hasCachedAttachmentMessages,
  messageReferences,
  type AttachmentMessage,
} from '../attachments/services/messages';
import { viewRequest } from '../attachments/services/view';
import { AttachmentCard } from '../attachments/components/attachments';
import { AttachmentImageGallery } from '../attachments/components/image';
import { useNearViewport } from '../../shared/hooks/use-near-viewport';
import { CommandMessageText } from './command-message';
import { ChatStatusRow } from '../../shared/components/chat-status-row';
import { FileName } from '../../shared/components/file-name';
import { deliveryGlyph } from '../../shared/lib/delivery-glyph';
import { MessageCaptionAnchor } from '../../shared/components/message-action-slot';
const delivery = localized(
  () =>
    ({
      unknown: t('deliveryUnconfirmedCheckHistory'),
      failed: t('sendFailed'),
      cancelled: commonText('canceled'),
    }) as const,
);
export const isPreviewImage = (mime = '') => chatImageMime.test(mime);

function renderAttachmentRuns<T>(
  items: T[],
  isImage: (item: T) => boolean,
  render: (item: T, index: number) => ReactElement,
  keepHidden = false,
) {
  // Group adjacent items only. Thumbnail URLs use the original upload index.
  const groups: ReactNode[] = [];
  for (let index = 0; index < items.length;) {
    const image = isImage(items[index]);
    const rows: ReactElement[] = [];
    do {
      rows.push(render(items[index], index));
      index++;
    } while (index < items.length && isImage(items[index]) === image);
    if (rows.length === 1) groups.push(rows[0]);
    else if (image)
      groups.push(<PhotoGrid key={rows[0].key} photos={rows} keepHidden={keepHidden} />);
    else groups.push(<AttachmentRows key={rows[0].key} rows={rows} />);
  }
  return groups;
}
export function hasAttachmentMessage(message: Message) {
  return (
    !!message.attachmentViews?.length ||
    (message.role === 'user' &&
      (!!message.attachmentUploads?.length ||
        !!message.attachmentRef ||
        !!message.missingImage ||
        messageReferences(message.text, message.attachmentRef).length > 0))
  );
}
type AttachmentMessageProps = {
  message: Message;
  imageCache?: HistoryCache;
  onLoaded?: (message: Message, views: AttachmentMessage[]) => void;
  processing?: ReturnType<typeof attachmentProcessing>;
};

export function AttachmentMessageStatus({
  message,
  processing = attachmentProcessing(message),
}: AttachmentMessageProps) {
  const uploads = message.attachmentViews?.length
    ? []
    : (message.attachmentUploads || []).filter((file) => file.progress?.phase === 'failed');
  const deliveryStatus = message.attachmentViews
    ?.map((view) => view.delivery_status)
    .find((status) => status in delivery());
  const deliveryTitle = deliveryStatus
    ? delivery()[deliveryStatus as keyof ReturnType<typeof delivery>]
    : undefined;
  if (!uploads.length && !deliveryTitle && !message.retry) {
    if (processing) return processing.part ? null : processing.content;
    return message.queueNotice ? <ChatStatusRow title={message.queueNotice} /> : null;
  }
  const title = uploads.length
    ? uploads.length === 1
      ? t('attachmentUploadFailed')
      : t('attachmentFailures', { length: uploads.length })
    : deliveryTitle || t('attachmentMessageNeedsAttention');
  const uploadDetails = uploads
    .map((file) => [file.name, file.progress?.error].filter(Boolean).join(' · '))
    .join(listSeparator);
  const detail = uploadDetails || (message.queueNotice !== title ? message.queueNotice : undefined);
  return (
    <ChatStatusRow
      title={title}
      detail={detail}
      inActions
      tone={uploads.length || deliveryStatus === 'failed' || message.retry ? 'error' : 'neutral'}
      retry={
        message.retry && {
          label: message.retryLabel || commonText('retry'),
          run: () => void message.retry?.(),
        }
      }
    >
      {message.retry && message.queued && message.cancelQueued && (
        <button
          type="button"
          aria-label={t('removeFailedAttachment')}
          onClick={() => void message.cancelQueued?.()}
        >
          {t('remove')}
        </button>
      )}
    </ChatStatusRow>
  );
}
function usesLocalAttachmentContent(message: Message) {
  return (
    message.missingImage ||
    imageMessageId.test(message.attachmentRef ?? '') ||
    localAttachmentMessageId.test(message.attachmentRef ?? '')
  );
}
export function originalMessageText(message: Message) {
  const text = message.attachmentViews?.flatMap((view) =>
    view.parts.filter((part) => part.type === 'text').map((part) => part.text),
  );
  return (
    text?.join('\n') ??
    ((message.attachmentUploads?.length || usesLocalAttachmentContent(message)) &&
    !message.attachmentOnly
      ? message.text
      : hasAttachmentMessage(message)
        ? ''
        : message.text)
  );
}
function LocalAttachments({
  message,
  imageCache,
  endpoint,
}: AttachmentMessageProps & { endpoint: string }) {
  const { attachmentRef, sceneId, attachmentUploads, localDocumentNames } = message;
  const scopeKey = `${sceneId ?? ''}\0${attachmentRef ?? ''}`;
  const cached = useMemo(() => {
    const live = attachmentUploads?.flatMap((file) =>
      file.direct && file.blob ? [{ name: file.name, blob: file.blob }] : [],
    );
    if (live?.length) return { images: live, localNames: localDocumentNames };
    return attachmentRef ? imageCache?.peekPreviews(sceneId ?? '', attachmentRef) : { images: [] };
  }, [attachmentUploads, attachmentRef, imageCache, sceneId, localDocumentNames]);
  const [fetched, setFetched] = useState<{ key: string; previews: AttachmentPreviews }>();
  const previews = cached ?? (fetched?.key === scopeKey ? fetched.previews : undefined);
  const names = localDocumentNames ?? previews?.localNames;
  const files = previews?.images;
  const [images, setImages] = useState<{ name: string; blob: Blob; src: string }[]>();
  const [selected, select] = useState<string>();
  useEffect(() => {
    if (cached !== undefined) return;
    if (!attachmentRef || !imageCache) {
      setFetched({ key: scopeKey, previews: { images: [] } });
      return;
    }
    let active = true;
    void imageCache.readPreviews(sceneId ?? '', attachmentRef).then(
      (loaded) => {
        if (active) setFetched({ key: scopeKey, previews: loaded });
      },
      () => {
        if (active) setFetched({ key: scopeKey, previews: { images: [] } });
      },
    );
    return () => {
      active = false;
    };
  }, [attachmentRef, sceneId, imageCache, cached, scopeKey]);
  useLayoutEffect(() => {
    if (!files?.length) {
      setImages(files ? [] : undefined);
      return;
    }
    const next = files.map((file) => ({ ...file, src: URL.createObjectURL(file.blob) }));
    setImages(next);
    return () => {
      next.forEach((item) => URL.revokeObjectURL(item.src));
    };
  }, [files]);
  const documents = names?.length ? (
    <DocumentRecovery
      key={scopeKey}
      names={names}
      scene={sceneId ?? ''}
      reference={attachmentRef ?? ''}
      endpoint={endpoint}
      cache={imageCache}
      previews={previews}
      sync={previews?.documentSync ?? message.documentSync}
    />
  ) : null;
  if (!files) {
    return imageMessageId.test(attachmentRef ?? '') ? (
      <AttachmentImageUpload src="" name={t('attachmentMessage')} />
    ) : (
      documents
    );
  }
  if (!files.length)
    return imageMessageId.test(attachmentRef ?? '') ? (
      <small>{commonText('unableToLoadImage')}</small>
    ) : (
      documents
    );
  const resolved =
    images &&
    images.length === files.length &&
    images.every((item, i) => item.blob === files[i].blob)
      ? images
      : undefined;
  const photos = files.map((file, index) => {
    const src = resolved?.[index]?.src ?? '';
    return (
      <AttachmentImageUpload
        key={`${scopeKey}:${index}`}
        name={file.name}
        blob={file.blob}
        src={src}
        open={files.length > 1 && src ? () => select(src) : undefined}
      />
    );
  });
  return (
    <>
      {documents}
      {photos.length > 1 ? <PhotoGrid photos={photos} /> : photos}
      {selected && resolved && (
        <RemoteImageGalleryPreview
          items={resolved}
          initialSrc={selected}
          onClose={() => select(undefined)}
        />
      )}
    </>
  );
}

export function AttachmentMessageContent({
  message,
  imageCache,
  onLoaded,
  processing = attachmentProcessing(message),
  endpoint = message.attachmentEndpoint || '',
  cacheScope = endpoint,
}: AttachmentMessageProps & { endpoint?: string; cacheScope?: string }) {
  const direct = usesLocalAttachmentContent(message);
  const cached =
    direct ||
    hasCachedAttachmentMessages(cacheScope, messageReferences(message.text, message.attachmentRef));
  const { ref, ready } = useNearViewport<HTMLDivElement>(
    !!message.attachmentUploads?.length || !!message.attachmentViews?.length || cached,
  );
  return (
    <div ref={ref} className="attachment-message-host">
      {ready && direct ? (
        <div className="content attachment-message">
          <div>
            {message.missingImage ? (
              <small>{commonText('unableToLoadImage')}</small>
            ) : (
              <LocalAttachments
                endpoint={endpoint}
                key={message.attachmentRef}
                message={message}
                imageCache={imageCache}
              />
            )}
            {!message.attachmentOnly && message.text && (
              <div className="attachment-caption">
                <div className="attachment-message-copy">
                  <p className="attachment-original-text">
                    <CommandMessageText text={message.text} />
                  </p>
                </div>
                <MessageCaptionAnchor />
              </div>
            )}
          </div>
        </div>
      ) : ready ? (
        <LoadedAttachmentMessage
          imageCache={imageCache}
          message={message}
          onLoaded={onLoaded}
          processing={processing}
          endpoint={endpoint}
          cacheScope={cacheScope}
        />
      ) : (
        <div className="content attachment-deferred" aria-label={t('attachmentMessage')}>
          {t('attachmentMessage')}
        </div>
      )}
    </div>
  );
}
function LoadedAttachmentMessage({
  imageCache,
  message,
  onLoaded,
  processing,
  endpoint,
  cacheScope,
}: AttachmentMessageProps & { endpoint: string; cacheScope: string }) {
  const [fetched, setFetched] = useState<{ key: string; views: AttachmentMessage[] }>({
      key: '',
      views: [],
    }),
    [error, setError] = useState(''),
    [attempt, setAttempt] = useState(0);
  const [localImages, setLocalImages] = useState<({ src: string; blob: Blob } | undefined)[]>([]);
  // Keep the same object URLs across the upload -> server message transition.
  useLayoutEffect(() => {
    const images = (message.attachmentUploads || []).map((file) =>
      !file.direct && file.blob && isPreviewImage(file.mime)
        ? { src: URL.createObjectURL(file.blob), blob: file.blob }
        : undefined,
    );
    setLocalImages(images);
    return () =>
      images.forEach((image) => {
        if (image) URL.revokeObjectURL(image.src);
      });
  }, [message.attachmentUploads]);
  const ids = messageReferences(message.text, message.attachmentRef).join(',');
  const service = attachmentMessageReader(
    cacheScope,
    viewRequest(endpoint, new AbortController().signal),
  );
  const hasViews = !!message.attachmentViews?.length;
  useEffect(() => {
    if (hasViews || !ids) return;
    let active = true;
    setError('');
    void Promise.all(ids.split(',').map((id) => service.get(id)))
      .then((views) => {
        if (!active) return;
        setFetched({ key: JSON.stringify([endpoint, ids]), views });
        onLoaded?.(message, views);
      })
      .catch(() => {
        if (active)
          setError(
            hasBrowserAttachments()
              ? attachmentText('webAttachmentUnavailable')
              : t('unableToLoadAttachmentMessage'),
          );
      });
    return () => {
      active = false;
    };
  }, [ids, endpoint, hasViews, attempt, service, message, onLoaded]);
  const cached = ids
    ? ids
        .split(',')
        .map((id) => service.cache.get(id))
        .filter((view): view is AttachmentMessage => !!view)
    : [];
  const views = hasViews
    ? message.attachmentViews!
    : cached.length === ids.split(',').length
      ? cached
      : fetched.key === JSON.stringify([endpoint, ids])
        ? fetched.views
        : [];
  const overlay = useContext(ChatOverlayRoot);
  const [uploadIndex, selectUpload] = useState<number>();
  if (!views.length && message.attachmentUploads?.length) {
    const photos = message.attachmentUploads.flatMap((file, index) => {
      const src = localImages[index]?.src;
      return src && file.progress?.phase !== 'failed' ? [{ src, name: file.name, index }] : [];
    });
    const active = photos[uploadIndex ?? -1];
    return (
      <div className="content attachment-message">
        <div>
          {!message.attachmentOnly && (
            <div className="attachment-caption">
              <div className="attachment-message-copy">
                <p className="attachment-original-text">
                  <CommandMessageText text={message.text} />
                </p>
              </div>
              <MessageCaptionAnchor />
            </div>
          )}
          {active && uploadIndex !== undefined && (
            <ImageViewer
              name={active.name}
              src={active.src}
              actions={null}
              onClose={() => selectUpload(undefined)}
              navigation={{
                index: uploadIndex,
                total: photos.length,
                items: photos,
                select: selectUpload,
                previous: () => selectUpload(uploadIndex - 1),
                next: () => selectUpload(uploadIndex + 1),
              }}
            />
          )}
          {renderAttachmentRuns(
            message.attachmentUploads,
            (file) => !!file.blob && isPreviewImage(file.mime) && file.progress?.phase !== 'failed',
            (file, index) => {
              const p = file.progress,
                complete = p?.phase === 'complete',
                failed = p?.phase === 'failed';
              const total = p?.total || file.size;
              const percent =
                p?.phase === 'uploading' && total > 0
                  ? Math.min(99, Math.floor((p.loaded / total) * 100))
                  : undefined;
              const status = failed
                ? undefined
                : p?.phase === 'sending'
                  ? undefined
                  : complete
                    ? t('uploadComplete')
                    : p?.phase === 'confirming'
                      ? t('confirmingUpload')
                      : p?.phase === 'uploading'
                        ? percent === undefined
                          ? t('uploadingAttachment')
                          : t('uploadingPercent', { percent })
                        : p
                          ? t('preparingUpload')
                          : t('waitingToUpload');
              if (file.blob && isPreviewImage(file.mime) && !failed)
                return (
                  <AttachmentImageUpload
                    key={index}
                    src={localImages[index]?.src || ''}
                    open={
                      photos.length > 1
                        ? () => selectUpload(photos.findIndex((photo) => photo.index === index))
                        : undefined
                    }
                    blob={file.blob}
                    name={file.name}
                    percent={percent}
                    status={complete ? undefined : status}
                  />
                );
              return (
                <section
                  className="attachment-card attachment-upload-card"
                  data-format={file.name.split('.').pop()?.toLowerCase()}
                  key={index}
                  aria-label={file.name}
                >
                  <div className="attachment-file-row">
                    <span className="attachment-file-icon" aria-hidden="true">
                      <img
                        alt=""
                        src={deliveryGlyph(file.name.split('.').pop()?.toLowerCase() || '')}
                      />
                    </span>
                    <span className="attachment-file-label">
                      <FileName name={file.name} />
                      <small>
                        {status && `${status} · `}
                        {formatBytes(file.size)}
                      </small>
                    </span>
                    {message.cancelQueued &&
                      !failed &&
                      !complete &&
                      message.queuePhase !== 'sending' && (
                        <button
                          type="button"
                          title={t('cancelQueuedMessage')}
                          onClick={() => void message.cancelQueued?.()}
                        >
                          {commonText('cancel')}
                        </button>
                      )}
                    {failed && message.retry && (
                      <button type="button" onClick={() => void message.retry?.()}>
                        {commonText('retry')}
                      </button>
                    )}
                  </div>
                  {percent !== undefined && (
                    <progress
                      aria-label={t('uploadProgressForName', { name: file.name })}
                      max={100}
                      value={percent}
                    />
                  )}
                </section>
              );
            },
          )}
        </div>
      </div>
    );
  }
  if (!views.length)
    return (
      <div className="content attachment-fallback">
        {error ? (
          <ChatStatusRow
            title={error}
            tone="error"
            inActions
            retry={{
              label: t('retryLoading'),
              run: () => {
                setError('');
                setAttempt(attempt + 1);
              },
            }}
          />
        ) : (
          <p role="status">{t('loadingAttachmentMessage')}</p>
        )}
        <details>
          <summary>{t('viewRawMessage')}</summary>
          <pre>{message.text}</pre>
        </details>
      </div>
    );

  const groups =
    views.length > 1 && views.every((v) => v.channel === 'portal')
      ? [{ ...views[0], parts: views.flatMap((v) => v.parts) }]
      : views;
  return (
    <div className="content attachment-message">
      {groups.map((view) => {
        const parts = view.parts.filter((part) => part.type === 'attachment' || part.text.trim());
        {
          parts.sort((a, b) => Number(a.type === 'text') - Number(b.type === 'text'));
        }
        const content: ReactNode[] = [];
        let attachmentIndex = 0;
        for (let start = 0; start < parts.length;) {
          const type = parts[start].type;
          let end = start + 1;
          while (parts[end]?.type === type) end++;
          const run = parts.slice(start, end);
          if (type === 'text') {
            content.push(
              <div key={start} className="attachment-caption">
                <div className="attachment-message-copy">
                  {run.map(
                    (part, index) =>
                      part.type === 'text' && (
                        <p className="attachment-original-text" key={index}>
                          <CommandMessageText text={part.text} />
                        </p>
                      ),
                  )}
                </div>
                <MessageCaptionAnchor />
              </div>,
            );
          } else {
            const attachments = run.filter((part) => part.type === 'attachment');
            const expandedFiles =
              attachments.filter((part) => !isPreviewImage(part.mime)).length <= 2;
            content.push(
              <Fragment key={start}>
                {renderAttachmentRuns(
                  attachments,
                  (part) => isPreviewImage(part.mime),
                  (part, index) => (
                    <AttachmentCard
                      key={part.attachment_id}
                      showExcerpt={expandedFiles}
                      part={part}
                      endpoint={endpoint}
                      processing={processing?.part === part ? processing.content : undefined}
                      localImage={
                        views.length === 1 ? localImages[attachmentIndex + index] : undefined
                      }
                    />
                  ),
                  !overlay || hasBrowserAttachments(),
                )}
              </Fragment>,
            );
            attachmentIndex += attachments.length;
          }
          start = end;
        }
        return (
          <div key={view.message_id}>
            {message.attachmentRef === view.message_id && (
              <LocalAttachments endpoint={endpoint} message={message} imageCache={imageCache} />
            )}
            {view.channel !== 'portal' && (
              <small>
                {view.channel} · {view.scene_label}
              </small>
            )}
            <AttachmentImageGallery
              images={parts
                .filter((part) => part.type === 'attachment')
                .flatMap((part, index) =>
                  isPreviewImage(part.mime)
                    ? [
                        {
                          id: part.attachment_id,
                          name: part.name,
                          src: views.length === 1 ? localImages[index]?.src : undefined,
                        },
                      ]
                    : [],
                )}
              endpoint={endpoint}
            >
              {content}
            </AttachmentImageGallery>
          </div>
        );
      })}
    </div>
  );
}
