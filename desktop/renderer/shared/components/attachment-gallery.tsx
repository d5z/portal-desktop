import { useCallback, useState } from 'react';
import { t as commonText } from '../locales/common';
import { ImageViewer } from './image-viewer';
import { AttachmentDownload } from './attachment-download';

export type AttachmentPreviewImage = { id: string; name: string; src: string };
export type AttachmentPreview = { items: AttachmentPreviewImage[]; selectedId: string };
export function AttachmentGalleryPreview({
  items,
  selectedId,
  endpoint,
  onClose,
  request,
}: AttachmentPreview & {
  endpoint: string;
  onClose(): void;
  request?: (
    id: string,
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => Promise<Response>;
}) {
  const [index, setIndex] = useState(() => items.findIndex((item) => item.id === selectedId));
  const image = items[index];
  const requestImage = useCallback<typeof fetch>(
    (input, init) => request!(image.id, input, init),
    [request, image.id],
  );

  return (
    <ImageViewer
      src={image.src}
      name={image.name}
      onClose={onClose}
      navigation={
        items.length > 1
          ? {
              index,
              total: items.length,
              items,
              select: setIndex,
              previous: () => setIndex(index - 1),
              next: () => setIndex(index + 1),
            }
          : undefined
      }
      actions={
        <AttachmentDownload
          iconOnly
          key={image.id}
          endpoint={endpoint}
          id={image.id}
          name={image.name}
          request={request ? requestImage : undefined}
        >
          {commonText('downloadOriginalImage')}
        </AttachmentDownload>
      }
    />
  );
}
