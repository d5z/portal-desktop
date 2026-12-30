import { t } from '../../locales/preview';
import { localeTag } from '../../../shared/i18n';
import { useRef, useEffect } from 'react';
export function PptxPreview({ blob, cover }: { blob: Blob; cover?: (count: number) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  useEffect(() => () => port.current?.close(), []);
  return (
    <iframe
      ref={frame}
      title={t('slidePreview')}
      sandbox="allow-scripts"
      src={new URL('pptx-preview.html', location.href).href}
      tabIndex={cover ? -1 : undefined}
      onLoad={() => {
        const channel = cover ? new MessageChannel() : undefined;
        if (channel && cover) {
          port.current?.close();
          port.current = channel.port1;
          channel.port1.onmessage = ({ data }) => {
            if (Number.isSafeInteger(data) && data >= 0) cover(data);
            channel.port1.close();
          };
        }
        frame.current?.contentWindow?.postMessage(
          {
            type: 'pptx:open',
            blob,
            lang: localeTag,
            labels: {
              previous: t('previousSlide'),
              next: t('nextSlide'),
              thumbs: t('slideThumbnails'),
              loading: t('loadingSlides'),
              slide: t('slideNumber', { number: '{number}' }),
              hidden: t('hiddenSlide'),
              viewHidden: t('viewHiddenSlide', { number: '{number}' }),
              skipHidden: t('skipHiddenSlides', { number: '{number}' }),
              remainingHidden: t('remainingSlidesHidden'),
              allHidden: t('allSlidesHidden'),
              failed: t('slidePreviewFailed'),
            },
          },
          '*',
          channel ? [channel.port2] : [],
        );
      }}
    />
  );
}
