import { useLocale } from '../../shared/hooks/use-locale';
import { localized } from '../../../shared/i18n';
import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import { Icon } from '../../shared/icons/icon';
import {
  createContext,
  useContext,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  type GenerationSnapshot,
  type ImageGenerationJob,
  type ImageGenerationReceipt,
  imageGenerationBlocks,
} from '../../../shared/files/generation';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { MarkdownReferenceScope } from '../../shared/components/markdown-references';
import { MessageAction } from '../../shared/components/message-action-slot';
import { MessageImageGroup } from '../../shared/components/message-image-group';
import { RemoteImage, RemoteImageGroup } from '../../shared/components/remote-image';
import { ImageGenerationDownload } from './image-generation-download';
import {
  imageGenerationQuery,
  watchImageGeneration,
  type GenerationViewState,
} from '../services/image-generations';
import { useNearViewport } from '../../shared/hooks/use-near-viewport';
import { ChatStatusRow } from '../../shared/components/chat-status-row';

export const GenerationQueryContext = createContext<typeof imageGenerationQuery | null>(null);

const labels = localized((): Record<GenerationSnapshot['status'], string> => ({
  queued: t('queued'),
  running: t('generating'),
  uncertain: t('resultPendingVerification'),
  succeeded: t('generated'),
  failed: t('generationFailed'),
  cancelled: commonText('canceled'),
}));
function PictureIcon() {
  return (
    <Icon
      name="image-rounded"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}
function GenerationDither() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current!;
    const ctx = element.getContext('2d');
    if (!ctx) return;
    const context: CanvasRenderingContext2D = ctx;
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let width = 0,
      height = 0,
      frame = 0,
      visible = false;
    let pointer: { x: number; y: number } | null = null;
    let x = 0,
      y = 0;
    function draw(time: number) {
      const moving = !motion.matches && visible;
      const targetX = moving
        ? (pointer?.x ?? width * (0.5 + Math.sin(time / 1700) * 0.12))
        : width / 2;
      const targetY = moving
        ? (pointer?.y ?? height * (0.5 + Math.cos(time / 2100) * 0.1))
        : height / 2;
      x += (targetX - x) * (moving ? 0.12 : 1);
      y += (targetY - y) * (moving ? 0.12 : 1);
      const radius = Math.min(width, height) * 0.38;
      context.clearRect(0, 0, width, height);
      for (let row = (height % 10) / 2; row < height; row += 10) {
        for (let column = (width % 10) / 2; column < width; column += 10) {
          const dx = column - x,
            dy = row - y;
          const distance = Math.hypot(dx, dy);
          const proximity = Math.max(0, 1 - distance / radius);
          const strength = proximity * proximity * (3 - 2 * proximity);
          const offset = (strength * strength * 9) / (distance || 1);
          context.globalAlpha = 0.16 + strength * 0.7;
          context.beginPath();
          context.arc(
            column + dx * offset,
            row + dy * offset,
            0.65 + strength * 0.85,
            0,
            Math.PI * 2,
          );
          context.fill();
        }
      }
      if (moving) frame = requestAnimationFrame(draw);
    }
    function paint() {
      cancelAnimationFrame(frame);
      context.fillStyle = getComputedStyle(element).color;
      draw(performance.now());
    }
    const resize = new ResizeObserver(([entry]) => {
      ({ width, height } = entry.contentRect);
      const dpr = Math.min(devicePixelRatio, 2);
      element.width = Math.round(width * dpr);
      element.height = Math.round(height * dpr);
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      x = width / 2;
      y = height / 2;
      paint();
    });
    const visibility = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      paint();
    });
    const theme = new MutationObserver(paint);
    const move = (event: PointerEvent) => {
      pointer = { x: event.offsetX, y: event.offsetY };
    };
    const leave = () => {
      pointer = null;
    };
    resize.observe(element);
    visibility.observe(element);
    theme.observe(document.documentElement, { attributeFilter: ['data-theme'] });
    motion.addEventListener('change', paint);
    element.addEventListener('pointermove', move);
    element.addEventListener('pointerleave', leave);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      visibility.disconnect();
      theme.disconnect();
      motion.removeEventListener('change', paint);
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerleave', leave);
    };
  }, []);
  return <canvas ref={canvas} className="image-generation-dither" aria-hidden="true" />;
}

const settledGenerationSnapshots = new Map<string, GenerationSnapshot>();
const seenGenerationImages = new Set<string>();
function generationCacheKey(endpoint: string, being: string, job: ImageGenerationJob) {
  return `${endpoint}\0${being}\0${job.generation_id || job.client_request_id}`;
}
function readSettledGeneration(key: string) {
  const cached = settledGenerationSnapshots.get(key);
  if (!cached) return undefined;
  settledGenerationSnapshots.delete(key);
  settledGenerationSnapshots.set(key, cached);
  return cached;
}
function rememberSettledGeneration(key: string, snapshot?: GenerationSnapshot) {
  if (
    !snapshot ||
    (snapshot.status !== 'failed' &&
      !(snapshot.status === 'succeeded' && snapshot.outputs.length > 0))
  )
    return;
  settledGenerationSnapshots.delete(key);
  settledGenerationSnapshots.set(key, snapshot);
  while (settledGenerationSnapshots.size > 128) {
    const oldest = settledGenerationSnapshots.keys().next().value;
    if (oldest === undefined) break;
    settledGenerationSnapshots.delete(oldest);
  }
}
function rememberSeenGenerationImage(src: string) {
  seenGenerationImages.delete(src);
  seenGenerationImages.add(src);
  while (seenGenerationImages.size > 256) {
    const oldest = seenGenerationImages.values().next().value;
    if (oldest === undefined) break;
    seenGenerationImages.delete(oldest);
  }
}

function GeneratedPhoto({
  src,
  name,
  loaded,
  seen,
  onLoad,
  onError,
  children,
}: {
  src: string;
  name: string;
  loaded: boolean;
  seen?: boolean;
  onLoad(): void;
  onError(): void;
  children?: ReactNode;
}) {
  return (
    <div
      className="image-generation-photo"
      data-loaded={loaded}
      data-seen={seen || undefined}
      aria-busy={!loaded}
    >
      <RemoteImage src={src} name={name} onLoad={onLoad} onError={onError} />
      {!loaded && (
        <div className="image-generation-loading">
          <GenerationDither />
        </div>
      )}
      {children}
    </div>
  );
}
function ImageGenerationCard({
  job,
  endpoint,
  being,
  report,
  statusInActions,
  multiple,
}: {
  job: ImageGenerationJob;
  endpoint: string;
  being: string;
  report: (key: string, snapshot: GenerationSnapshot | undefined) => void;
  statusInActions: boolean;
  multiple: boolean;
}) {
  const cacheKey = generationCacheKey(endpoint, being, job);
  const cachedSnapshot = readSettledGeneration(cacheKey);
  const { ref, ready } = useNearViewport<HTMLElement>(Boolean(cachedSnapshot));
  const [state, setState] = useState<GenerationViewState>(() =>
    cachedSnapshot
      ? { snapshot: cachedSnapshot, busy: false, canQuery: false }
      : { busy: true, canQuery: false },
  );
  const [refreshAttempt, setRefreshAttempt] = useState(0);
  const [imageAttempt, setImageAttempt] = useState(0);
  const [loadedImages, setLoadedImages] = useState<Record<string, number>>(() => {
    if (!cachedSnapshot || cachedSnapshot.status !== 'succeeded') return {};
    const initial: Record<string, number> = {};
    for (const output of cachedSnapshot.outputs) {
      if (seenGenerationImages.has(output.view_url)) initial[output.view_url] = 0;
    }
    return initial;
  });
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const watcher = useRef<ReturnType<typeof watchImageGeneration> | null>(null);
  const query = useContext(GenerationQueryContext) ?? imageGenerationQuery;
  useEffect(() => {
    if (!ready) return;
    if (refreshAttempt === 0 && readSettledGeneration(cacheKey)) return;
    setFailedImage(null);
    const current = watchImageGeneration(job, query(endpoint, being), (next) => {
      rememberSettledGeneration(cacheKey, next.snapshot);
      setState(next);
    });
    watcher.current = current;
    return () => {
      current.stop();
      watcher.current = null;
    };
  }, [job, endpoint, being, ready, query, cacheKey, refreshAttempt]);
  const snapshot = state.snapshot;
  useEffect(() => {
    report(job.client_request_id, snapshot);
  }, [report, job.client_request_id, snapshot]);
  const outputs = snapshot?.status === 'succeeded' ? snapshot.outputs : [];
  const imageFailed =
    failedImage !== null && outputs.some((output) => output.view_url === failedImage);
  const active =
    ready &&
    !state.notice &&
    !imageFailed &&
    (!snapshot || snapshot.status === 'queued' || snapshot.status === 'running');
  const label = snapshot
    ? snapshot.status === 'running' && snapshot.stage === 'validate_convert'
      ? t('verifyingImage')
      : labels()[snapshot.status]
    : job.submission === 'unknown'
      ? t('checkingSubmission')
      : job.submission === 'rejected'
        ? t('submissionRejected')
        : t('checking');
  const statusTitle = imageFailed
    ? t('imageFailedToLoad')
    : snapshot?.status === 'succeeded' && !outputs.length
      ? snapshot.availability === 'expired'
        ? t('imageNoLongerAvailable')
        : t('generatedImageUnavailable')
      : state.notice &&
          (!snapshot || snapshot.status === 'queued' || snapshot.status === 'running') &&
          job.submission !== 'rejected'
        ? t('unableToCheckStatus')
        : label;
  const failed =
    imageFailed ||
    !!state.notice ||
    job.submission === 'rejected' ||
    snapshot?.status === 'failed' ||
    (snapshot?.status === 'succeeded' && !outputs.length);
  const retry = imageFailed
    ? {
        label: t('reloadImage'),
        run: () => {
          setImageAttempt((n) => n + 1);
          setFailedImage(null);
        },
      }
    : state.canQuery || (snapshot?.status === 'succeeded' && !outputs.length)
      ? {
          label: t('checkStatusAgain'),
          disabled: state.busy,
          run: () => {
            settledGenerationSnapshots.delete(cacheKey);
            if (watcher.current) watcher.current.retry();
            else setRefreshAttempt((n) => n + 1);
          },
        }
      : undefined;
  const status = !active && ((ready && (!outputs.length || imageFailed)) || state.notice) && (
    <ChatStatusRow
      title={statusTitle}
      detail={
        state.notice ||
        (snapshot?.status === 'failed' ? snapshot.error_code || undefined : undefined)
      }
      tone={failed ? 'error' : 'neutral'}
      retry={retry}
      mediaStatus
    />
  );
  const hasMultipleOutputs = outputs.length > 1;
  const grouped =
    hasMultipleOutputs &&
    typeof document !== 'undefined' &&
    document.documentElement.dataset.chatHost === 'desktop';
  const photos = outputs.map(({ view_url: src }, index) => {
    const key = `${src}:${imageAttempt}`;
    const alreadySeen = seenGenerationImages.has(src);
    const loaded = loadedImages[src] === imageAttempt || (imageAttempt === 0 && alreadySeen);
    const download = loaded && (
      <ImageGenerationDownload
        key={key}
        src={src}
        name={hasMultipleOutputs ? `${job.title} ${index + 1}` : job.title}
        inMenu={multiple || hasMultipleOutputs}
      />
    );
    return {
      download,
      photo: (
        <GeneratedPhoto
          key={key}
          src={src}
          name={job.title}
          loaded={loaded}
          seen={alreadySeen}
          onLoad={() => {
            rememberSeenGenerationImage(src);
            setLoadedImages((previous) =>
              previous[src] === imageAttempt ? previous : { ...previous, [src]: imageAttempt },
            );
          }}
          onError={() => setFailedImage(src)}
        >
          {!grouped && download}
        </GeneratedPhoto>
      ),
    };
  });
  return (
    <section
      ref={ref}
      className="image-generation-card"
      aria-label={job.title}
      data-generation-id={snapshot?.id || job.generation_id || undefined}
    >
      {photos.length > 0 && !imageFailed ? (
        <>
          <div className="image-generation-images">
            {grouped ? (
              <MessageImageGroup grid className="generated-image-group" initiallyExpanded>
                {photos.map(({ photo }) => photo)}
              </MessageImageGroup>
            ) : (
              photos.map(({ photo }) => photo)
            )}
          </div>
          {/* Keep downloads mounted while the same photos switch between the grid and deck. */}
          {grouped && photos.map(({ download }) => download)}
        </>
      ) : (
        (active || !ready) && (
          <div
            className="image-generation-placeholder"
            data-active={active}
            data-status={snapshot?.status}
            data-phase={
              snapshot?.stage === 'validate_convert'
                ? 'refining'
                : snapshot?.status === 'running'
                  ? 'running'
                  : 'queued'
            }
            aria-busy={active || undefined}
          >
            {active && <GenerationDither />}
            {active && (
              <span className="image-generation-progress" role="progressbar" aria-label={label} />
            )}
          </div>
        )
      )}
      {status && (
        <>
          <div className="image-generation-status-frame" aria-hidden="true">
            <PictureIcon />
          </div>
          {statusInActions ? <MessageAction>{status}</MessageAction> : status}
        </>
      )}
      <div className="image-generation-caption-row">
        {active && (
          <span className="image-generation-state" role="status">
            <i aria-hidden="true" />
            {label}
          </span>
        )}
        {job.title !== label && (
          <p className="image-generation-caption" title={job.title}>
            {job.title}
          </p>
        )}
      </div>
    </section>
  );
}
const ImageGenerationMessage = memo(
  function ImageGenerationMessage({
    receipt,
    endpoint,
    statusInActions,
  }: {
    receipt: ImageGenerationReceipt;
    endpoint: string;
    statusInActions: boolean;
  }) {
    useLocale();

    const [completed, setCompleted] = useState<Record<string, GenerationSnapshot | undefined>>(
      () => {
        const initial: Record<string, GenerationSnapshot | undefined> = {};
        for (const job of receipt.jobs) {
          const cached = readSettledGeneration(generationCacheKey(endpoint, receipt.being_id, job));
          if (cached) initial[job.client_request_id] = cached;
        }
        return initial;
      },
    );
    const report = useCallback(
      (key: string, value: GenerationSnapshot | undefined) =>
        setCompleted((previous) =>
          previous[key] === value ? previous : { ...previous, [key]: value },
        ),
      [],
    );
    const count = receipt.jobs.filter(
      (job) => completed[job.client_request_id]?.status === 'succeeded',
    ).length;
    const items = useMemo(() => {
      const seen = new Set<string>();
      return receipt.jobs.flatMap((job) => {
        const snapshot = completed[job.client_request_id];
        return snapshot?.status === 'succeeded'
          ? snapshot.outputs.flatMap((output) => {
              if (seen.has(output.view_url)) return [];
              seen.add(output.view_url);
              return [{ src: output.view_url, name: job.title }];
            })
          : [];
      });
    }, [receipt, completed]);
    const grid =
      typeof document !== 'undefined' &&
      document.documentElement.dataset.chatHost === 'desktop' &&
      receipt.jobs.length > 1 &&
      items.length === receipt.jobs.length &&
      receipt.jobs.every((job) => completed[job.client_request_id]?.outputs?.length === 1);
    return (
      <div
        className="image-generation-message"
        aria-label={t('generateImages')}
        data-count={receipt.jobs.length}
      >
        <div className="image-generation-header">
          <span className="image-generation-title">
            <PictureIcon />
            {t('generateImages')}
          </span>
          <div className="image-generation-summary" role="status">
            <span className="image-generation-completion" aria-hidden="true">
              {receipt.jobs.map((job) => (
                <i
                  key={job.client_request_id}
                  data-complete={completed[job.client_request_id]?.status === 'succeeded'}
                />
              ))}
            </span>
            <span>{t('imagesGenerated', { count, total: receipt.jobs.length })}</span>
          </div>
        </div>
        <RemoteImageGroup items={items}>
          <div className={grid ? 'photo-grid' : 'image-generation-grid'} data-count={items.length}>
            {receipt.jobs.map((job, index) => (
              <div
                key={job.client_request_id}
                className={grid ? 'photo-cell' : undefined}
                inert={grid && index >= 4}
              >
                <ImageGenerationCard
                  job={job}
                  endpoint={endpoint}
                  being={receipt.being_id}
                  report={report}
                  statusInActions={statusInActions}
                  multiple={receipt.jobs.length > 1}
                />
                {grid && index === 3 && items.length > 4 && (
                  <span className="show-more-images">+{items.length - 4}</span>
                )}
              </div>
            ))}
          </div>
        </RemoteImageGroup>
      </div>
    );
  },
  (previous, next) =>
    previous.endpoint === next.endpoint &&
    previous.statusInActions === next.statusInActions &&
    JSON.stringify(previous.receipt) === JSON.stringify(next.receipt),
);
/** Match only Being receipt messages, before Markdown or Intelligent UI rendering. */
export function ImageGenerationAnswer({
  text,
  streaming,
  endpoint,
  enabled,
  children,
}: {
  text: string;
  streaming: boolean;
  endpoint: string;
  enabled: boolean;
  children: ReactNode | ((text: string, blockId: string) => ReactNode);
}) {
  const blocks = useMemo(() => imageGenerationBlocks(text), [text]);
  const webQuery = useContext(GenerationQueryContext);
  const hasReceipt = blocks.some((block) => block.kind === 'receipt');
  if (!text || (!hasReceipt && typeof children !== 'function'))
    return <>{typeof children === 'function' ? children(text, '') : children}</>;
  const standalone =
    blocks.filter((block) => block.kind === 'receipt' || block.text.trim()).length === 1;
  const seen = new Set<string>();
  // Keep existing prose mounted when an image receipt arrives in a later packet.
  return (
    <MarkdownReferenceScope text={hasReceipt ? text : ''}>
      <div className={hasReceipt ? 'image-generation-answer' : 'plain-chat-answer'}>
        {blocks.map((block) => {
          if (block.kind === 'text')
            return block.text.trim() ? (
              <div
                key={block.id}
                className={hasReceipt ? 'image-generation-prose' : 'plain-chat-answer'}
              >
                {typeof children === 'function' ? (
                  children(block.text, block.id === 'text-0' ? '' : block.id)
                ) : (
                  <ChatMessageMarkdown content={block.text} className="content" />
                )}
              </div>
            ) : null;
          const receipt = block.receipt;
          if (streaming)
            return (
              <div key={block.id} className="image-generation-message" role="status">
                {t('confirmingImageRequest')}
              </div>
            );
          if (!receipt)
            return (
              <div key={block.id} className="image-generation-message">
                <ChatStatusRow
                  title={t('invalidImageGenerationReceipt')}
                  detail={t('repairImageReceipt')}
                  tone="error"
                >
                  <details>
                    <summary>{t('viewRawReceipt')}</summary>
                    <pre>{block.text}</pre>
                  </details>
                </ChatStatusRow>
              </div>
            );
          const identity = JSON.stringify([
            receipt.being_id,
            receipt.jobs.map((job) => job.client_request_id).sort(),
          ]);
          const duplicate = seen.has(identity);
          if (duplicate)
            return (
              <p key={block.id} className="image-generation-notice">
                {t('duplicateImage')}
              </p>
            );
          seen.add(identity);
          if (!enabled && !webQuery)
            return (
              <div key={block.id} className="image-generation-message" role="status">
                {t('imageReceipts', { count: receipt.jobs.length })}
              </div>
            );
          if (!endpoint)
            return (
              <div key={block.id} className="image-generation-message">
                <ChatStatusRow title={t('unableToVerifyTheBeingConnection')} tone="error" />
              </div>
            );
          const statusInActions =
            standalone &&
            receipt.jobs.length === 1 &&
            typeof document !== 'undefined' &&
            document.documentElement.dataset.chatHost === 'desktop';
          return (
            <ImageGenerationMessage
              key={JSON.stringify([endpoint, identity])}
              receipt={receipt}
              endpoint={endpoint}
              statusInActions={statusInActions}
            />
          );
        })}
      </div>
    </MarkdownReferenceScope>
  );
}
