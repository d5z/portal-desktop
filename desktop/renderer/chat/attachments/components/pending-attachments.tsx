import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { t } from '../../../locales/chat';
import { ChatTooltipGroup } from '../../../shared/components/chat-action-tooltip';
import { FileName } from '../../../shared/components/file-name';
import { ImageViewer } from '../../../shared/components/image-viewer';
import type { ComposerHandle } from '../../../shared/components/rich-composer';
import { deliveryGlyph } from '../../../shared/lib/delivery-glyph';
import pendingPdf from '../../../shared/assets/delivery/pending.svg';
import { Icon } from '../../../shared/icons/icon';
import { formatBytes } from '../../../shared/lib/format-bytes';
import { pendingFolders } from '../services/source';
import type { Attachment, PendingAttachment } from '../../models/chat';
import { directImage, imagesFirst } from '../services/image-previews';

// Both composers share a single preview, opened in the document that owns the thumbnail.
export function useAttachmentPreview(files: Attachment[], floatingDocument?: Document) {
  const [pendingPreview, setPendingPreview] = useState<Attachment | null>(null);
  const previewOwner = useRef<Document | undefined>(undefined);
  const pendingImages = files.flatMap((file) => {
    if (!directImage(file)) return [];
    const src = file.previewUrl || (file.base64 && `data:${file.type};base64,${file.base64}`);
    return src ? [{ file, src, name: file.name }] : [];
  });
  const pendingImageIndex = pendingImages.findIndex((image) => image.file === pendingPreview);
  const activePendingImage = pendingImages[pendingImageIndex];
  useEffect(() => {
    if (pendingPreview && pendingImageIndex < 0) setPendingPreview(null);
  }, [pendingPreview, pendingImageIndex]);
  const previewDocument = previewOwner.current === floatingDocument ? floatingDocument : undefined;
  const preview = activePendingImage && (
    <ImageViewer
      key={previewDocument ? 'floating-preview' : 'main-preview'}
      src={activePendingImage.src}
      name={activePendingImage.name}
      onClose={() => setPendingPreview(null)}
      actions={null}
      ownerDocument={previewDocument}
      navigation={
        pendingImages.length > 1
          ? {
              index: pendingImageIndex,
              total: pendingImages.length,
              items: pendingImages,
              select: (index) => setPendingPreview(pendingImages[index].file),
              previous: () => setPendingPreview(pendingImages[pendingImageIndex - 1].file),
              next: () => setPendingPreview(pendingImages[pendingImageIndex + 1].file),
            }
          : undefined
      }
    />
  );

  return {
    viewer: preview,
    images: pendingImages,
    open(file: Attachment, owner: Document) {
      previewOwner.current = owner;
      setPendingPreview(file);
    },
  };
}

export function PendingAttachments({
  files,
  preview,
  hidden,
  editor,
  onRemove,
}: {
  files: PendingAttachment[];
  preview: ReturnType<typeof useAttachmentPreview>;
  hidden: boolean;
  editor: RefObject<ComposerHandle | null>;
  onRemove(index: number): void;
}) {
  const pending = useRef<HTMLDivElement>(null);
  const removedIndex = useRef<number | null>(null);
  useLayoutEffect(() => {
    const index = removedIndex.current;
    if (index === null) return;
    removedIndex.current = null;
    const list = pending.current;
    if (!list?.ownerDocument.hasFocus()) return;
    const controls = list.querySelectorAll<HTMLButtonElement>('.pending-file .remove');
    (controls[index] ?? controls[index - 1] ?? editor.current)?.focus();
  }, [files, editor]);
  return (
    <div
      id="pending-files"
      className={!hidden && files.length ? 'active' : ''}
      hidden={hidden}
      role="group"
      aria-label={t('pendingAttachments')}
    >
      <ChatTooltipGroup anchorRoot={pending}>
        <div className="pending-files-list" ref={pending} data-warm-tooltip-scope>
          {files
            .map((file, i) => ({
              file,
              i,
              thumbnail: preview.images.find((image) => image.file === file)?.src,
            }))
            .sort((a, b) => imagesFirst(a.file, b.file))
            .map(({ file, i, thumbnail }, position) => {
              const ext = file.name.split('.').pop()?.toLowerCase() || '';
              const folder =
                !thumbnail &&
                file.blob &&
                files.some((other) => other !== file && other.name === file.name)
                  ? pendingFolders.get(file.blob)
                  : undefined;
              const name = folder ? `${file.name} · ${folder}` : file.name;
              const title =
                !thumbnail && !file.loading ? `${name} · ${formatBytes(file.size)}` : undefined;
              const remove = t('removeName', { name });
              return (
                <div
                  className={`pending-file${thumbnail ? ' pending-file-image' : ''}`}
                  key={file.draftId}
                  data-reading={file.loading || undefined}
                >
                  <div className="pending-file-content" title={title}>
                    {thumbnail ? (
                      <button
                        className="pending-file-open"
                        type="button"
                        aria-label={t('previewName', { name: file.name })}
                        data-warm-tooltip={t('previewImage')}
                        onClick={(event) => {
                          preview.open(file, event.currentTarget.ownerDocument);
                        }}
                      >
                        <img
                          className="pending-file-preview"
                          src={thumbnail}
                          alt=""
                          draggable={false}
                        />
                      </button>
                    ) : (
                      <>
                        <img
                          alt=""
                          className="pending-file-icon"
                          src={ext === 'pdf' ? pendingPdf : deliveryGlyph(ext)}
                        />
                        <span className="pending-file-label">
                          <FileName name={file.name} title={folder ? title : file.name} />
                          <small
                            className={file.loading || folder ? undefined : 'pending-file-size'}
                            role={file.loading ? 'status' : undefined}
                          >
                            {file.loading ? t('reading') : folder || formatBytes(file.size)}
                          </small>
                        </span>
                      </>
                    )}
                    <button
                      className="remove"
                      type="button"
                      aria-label={remove}
                      title=""
                      data-warm-tooltip={folder ? remove : t('removeAttachment')}
                      onClick={() => {
                        removedIndex.current = position;
                        onRemove(i);
                      }}
                    >
                      <Icon name="chat-close" width={14} height={14} strokeWidth={2.5} />
                    </button>
                  </div>
                </div>
              );
            })}
        </div>
      </ChatTooltipGroup>
    </div>
  );
}
