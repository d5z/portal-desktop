import { t } from '../../locales/preview';
import { localeTag } from '../../../shared/i18n';
import { useRef } from 'react';
export function PptxPreview({ blob }: { blob: Blob }) {
  const frame = useRef<HTMLIFrameElement>(null);
  return (
    <iframe
      ref={frame}
      title={t('slidePreview')}
      sandbox="allow-scripts"
      src={new URL('pptx-preview.html', location.href).href}
      onLoad={() =>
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
              failed: t('slidePreviewFailed'),
            },
          },
          '*',
        )
      }
    />
  );
}
