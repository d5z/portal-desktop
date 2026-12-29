import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from 'react';
import { marked } from 'marked';
import type { BeingFile } from '../../../shared/files/being';
import type { deliveryPreview, DeliveryPreview } from '../services/delivery-preview';
import { t } from '../locales/common';
import { FileThumbnail } from './file-thumbnail';
import { HighlightedCode } from './markdown/highlight';
import styles from './being-files.module.scss';

export const HomeFilePreview = createContext<
  | (ReturnType<typeof deliveryPreview> & {
      showDirectory: (path: string) => void;
      browser?: boolean;
      closePreview?: () => void;
      openAttachment?(
        name: string,
        blob: Blob,
        signal: AbortSignal,
        previewOnly?: boolean,
      ): Promise<void>;
      identityKey: string;
      scope: string;
      OfficeCover: ComponentType<{
        blob: Blob;
        extension: string;
        report: (count: number) => void;
      }>;
    })
  | undefined
>(undefined);

export function useDeliveryFile(
  file: BeingFile,
  enabled: boolean,
  mode: 'cover' | 'viewer' = 'cover',
) {
  const source = useContext(HomeFilePreview);
  const [result, setResult] = useState<{
    source: typeof source;
    path: string;
    version?: string | number;
    blob?: Blob;
    changedTo?: string;
    error?: boolean;
  }>();
  const [attempt, retry] = useState(0);
  const { path, size, sha256 } = file;
  const version = sha256 ?? size;
  useEffect(() => {
    setResult(undefined);
    if (!enabled || !source) return;
    const controller = new AbortController();
    const receipt = { path, size, sha256 };
    const stop = source.watch(receipt, (blob) => {
      if (blob && mode !== 'cover') return;
      controller.abort();
      setResult({ source, path, version, blob, error: !blob });
    });
    void source.load(receipt, controller.signal, mode).then(
      ({ blob, changedTo }) => {
        if (!controller.signal.aborted)
          setResult({
            source,
            path,
            version,
            changedTo,
            blob: changedTo && mode === 'cover' ? undefined : blob,
          });
      },
      () => {
        if (!controller.signal.aborted) setResult({ source, path, version, error: true });
      },
    );
    return () => {
      stop();
      controller.abort();
    };
  }, [source, path, size, sha256, version, enabled, attempt, mode]);
  const current =
    enabled &&
    result &&
    result.source === source &&
    result.path === path &&
    result.version === version;
  return {
    ...(current ? result : undefined),
    retry: () => retry((n) => n + 1),
  };
}

export function DeliveryVersionNotice({
  file,
}: {
  file: Pick<DeliveryPreview, 'deliveredSha256' | 'changedTo' | 'currentOnly'>;
}) {
  const { deliveredSha256, changedTo } = file;
  if (!deliveredSha256 && !file.currentOnly) return null;
  const hash = deliveredSha256?.slice(0, 8);
  return (
    <p
      className={styles.version}
      data-slot="delivery-version"
      role={changedTo ? 'alert' : hash ? 'status' : 'note'}
      title={changedTo ?? deliveredSha256}
    >
      {!hash
        ? t('deliveryNoDigest')
        : changedTo
          ? t('deliveryShowingCurrent', { expected: hash, actual: changedTo.slice(0, 8) })
          : t('deliveryVersion', { hash })}
    </p>
  );
}

export function useDeliveryURL(blob?: Blob) {
  const [item, setURL] = useState<{ blob: Blob; value: string }>();
  useEffect(() => {
    if (!blob) {
      setURL(undefined);
      return;
    }
    const value = URL.createObjectURL(blob);
    setURL({ blob, value });
    return () => URL.revokeObjectURL(value);
  }, [blob]);
  return item && item.blob === blob ? item.value : undefined;
}

// Keep expensive decoders and sandbox frames only around visible messages.
export function useDeliveryViewport<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = ref.current!;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      rootMargin: '360px',
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, visible };
}

export function staticDocument(text: string, markdown: boolean, scrollable = false) {
  const template = document.createElement('template');
  template.innerHTML = markdown ? marked.parse(text, { async: false }) : text;
  template.content
    .querySelectorAll('script,iframe,object,embed,base,link,meta,template,noscript')
    .forEach((node) => node.remove());
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><style>html{overflow:${scrollable ? 'auto' : 'hidden'};color-scheme:light;background:white}body{font:16px/1.5 system-ui;margin:20px}*{animation:none!important;transition:none!important}</style>${template.innerHTML}`;
}

function TextCover({
  blob,
  ext,
  report,
}: {
  blob: Blob;
  ext: string;
  report: (count: number) => void;
}) {
  const [text, setText] = useState('');
  const html = ext === 'html' || ext === 'htm',
    markdown = ext === 'md' || ext === 'markdown';
  useEffect(() => {
    let current = true;
    void blob
      .slice(0, html ? 512 * 1024 : 64 * 1024)
      .text()
      .then((value) => {
        if (!current) return;
        if (html || markdown) setText(staticDocument(value, markdown));
        else {
          const lines = value.split(/\r?\n/);
          if (blob.size <= 64 * 1024) report(lines.length);
          setText(
            lines
              .slice(0, 7)
              .map((line) => line.slice(0, 160))
              .join('\n'),
          );
        }
      });
    return () => {
      current = false;
    };
  }, [blob, html, markdown, report]);
  if (html || markdown)
    return (
      <iframe sandbox="" referrerPolicy="no-referrer" title={ext} tabIndex={-1} srcDoc={text} />
    );
  return (
    <div className={styles.editor}>
      {text.split('\n').map((line, i) => (
        <div key={i}>
          <span>{i + 1}</span>
          <HighlightedCode text={line} language={ext} />
        </div>
      ))}
    </div>
  );
}

export function BeingFileCover({
  file,
  blob,
  ext,
  count,
  report,
}: {
  file: Pick<BeingFile, 'name' | 'path' | 'size'>;
  blob: Blob;
  ext: string;
  count?: number;
  report: (count: number) => void;
}) {
  const { OfficeCover } = useContext(HomeFilePreview)!;
  const source = useMemo(
    () => ({
      preview: async () => ({
        path: file.path,
        name: file.name,
        bytes: new Uint8Array(await blob.arrayBuffer()),
      }),
    }),
    [file.path, file.name, blob],
  );
  return (
    <div className={styles.cover} data-format={ext} aria-hidden="true" inert>
      <div className={styles.paper}>
        {ext === 'pdf' ? (
          <FileThumbnail file={file} source={source} cover onPageCount={report} />
        ) : ext === 'xlsx' || ext === 'pptx' ? (
          <OfficeCover extension={ext} blob={blob} report={report} />
        ) : (
          <TextCover blob={blob} ext={ext} report={report} />
        )}
      </div>
      {!!count && (ext === 'pdf' || ext === 'pptx') && (
        <span className={styles.pages}>
          {ext === 'pdf' ? t('deliveryPages', { count }) : `1 / ${count}`}
        </span>
      )}
    </div>
  );
}
