import { t } from '../../locales/home';
import { lazy, Suspense, useMemo, useRef } from 'react';
import type { HomeFilePreview } from '../../../shared/home/api';
import styles from './home-library.module.scss';
import { TextFile, FileImage } from '../../preview/components/file-preview-content';
const Pdf = lazy(() =>
  import('../../preview/components/pdf-preview').then((module) => ({ default: module.PdfPreview })),
);
const Xlsx = lazy(() =>
  import('../../preview/components/xlsx-preview').then((module) => ({
    default: module.XlsxPreview,
  })),
);
const Pptx = lazy(() =>
  import('../../preview/components/pptx-preview').then((module) => ({
    default: module.PptxPreview,
  })),
);
const textExtensions = new Set([
  'txt',
  'md',
  'markdown',
  'json',
  'csv',
  'tsv',
  'html',
  'htm',
  'css',
  'js',
  'ts',
  'tsx',
  'jsx',
  'py',
  'rs',
  'yaml',
  'yml',
  'toml',
  'xml',
  'sh',
  'log',
  'sql',
]);
const imageTypes: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};
export function HomeFileContent({ file, source }: { file: HomeFilePreview; source: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const extension = file.name.split('.').pop()?.toLowerCase() || '';
  const imageType = Object.hasOwn(imageTypes, extension) ? imageTypes[extension] : undefined;
  const blob = useMemo(
    () =>
      imageType || ['pdf', 'xlsx', 'pptx'].includes(extension)
        ? new Blob([new Uint8Array(file.bytes)], { type: imageType || 'application/octet-stream' })
        : undefined,
    [file, extension, imageType],
  );
  const text = useMemo(
    () => (textExtensions.has(extension) ? new TextDecoder().decode(file.bytes) : ''),
    [file, extension],
  );
  const html = extension === 'html' || extension === 'htm';
  return (
    <>
      {html && !source ? (
        <iframe
          ref={frame}
          className={styles.html}
          title={t('cloudHtmlPreview')}
          sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
          referrerPolicy="no-referrer"
          src="beings://preview/runtime.html"
          onLoad={() =>
            frame.current?.contentWindow?.postMessage(
              { type: 'home:html-preview', html: text },
              '*',
            )
          }
        />
      ) : (
        <Suspense
          fallback={
            <div className={styles.previewLoading} role="status">
              <span aria-hidden="true" />
              <span>{t('loadingPreview')}</span>
            </div>
          }
        >
          {blob ? (
            imageType ? (
              <FileImage blob={blob} name={file.name} />
            ) : extension === 'pdf' ? (
              <Pdf blob={blob} />
            ) : extension === 'xlsx' ? (
              <Xlsx blob={blob} />
            ) : (
              <Pptx blob={blob} />
            )
          ) : (
            <div className="client-file-body">
              {textExtensions.has(extension) ? (
                <TextFile source={source} extension={extension} text={text} />
              ) : (
                <p>{t('downloadThisFileToViewIt')}</p>
              )}
            </div>
          )}
        </Suspense>
      )}
    </>
  );
}

export function OfficeCover({
  blob,
  extension,
  report,
}: {
  blob: Blob;
  extension: string;
  report: (count: number) => void;
}) {
  return (
    <Suspense fallback={null}>
      {extension === 'xlsx' ? (
        <Xlsx blob={blob} cover={report} />
      ) : (
        <Pptx blob={blob} cover={report} />
      )}
    </Suspense>
  );
}
