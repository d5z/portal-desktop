import {
  attachmentFetch,
  downloadBlob,
  attachmentContentPath,
  hasBrowserAttachments,
} from '../services/attachment-transport';
import { t } from '../locales/attachments';
import { t as commonText } from '../locales/common';
import { Icon } from '../icons/icon';
import { ChatActionMenu } from './chat-action-menu';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MessageAction } from './message-action-slot';
import { ErrorIndicator } from './error-indicator';
import { deliveryGlyph } from '../lib/delivery-glyph';
import { FileName } from './file-name';
import { formatBytes } from '../lib/format-bytes';
import { ChatStatusRow } from './chat-status-row';
import { registerDownloadBridge } from '../services/file-preview-bridge';

export function useAttachmentDownloadBridge(endpoint: string, id: string) {
  useEffect(() => {
    if (!hasBrowserAttachments() && window.parent !== window)
      return registerDownloadBridge(endpoint, id);
  }, [endpoint, id]);
}

export function attachmentExtension(name: string) {
  return name.match(/.+\.([^.]+)$/)?.[1].toLowerCase() ?? '';
}

export function AttachmentFileInfo({
  name,
  size,
  extension,
}: {
  name: string;
  size: number;
  extension: string;
}) {
  return (
    <>
      <span className="attachment-file-icon" aria-hidden="true">
        {document.documentElement.dataset.chatHost === 'desktop' ? (
          <img alt="" src={deliveryGlyph(extension)} />
        ) : (
          <Icon name="chat-file" width="20" height="20" />
        )}
      </span>
      <span className="attachment-file-label">
        <FileName name={name} />
        <small className="attachment-file-metadata">
          {extension.toUpperCase() || commonText('file')} · {formatBytes(size)}
        </small>
      </span>
    </>
  );
}

export function AttachmentDownload({
  endpoint,
  id,
  artifact,
  name,
  children,
  file,
  details,
  audioMenu,
  iconOnly = false,
  apiBase = window.beings ? 'beings://chat' : '',
  request = fetch,
  cover,
  remotePreview,
  onPreview,
  previewing,
  parseFailed,
  previewFailure,
  onDownloaded,
}: {
  onDownloaded?: () => void;
  cover?: (downloaded: boolean) => ReactNode;
  remotePreview?: () => void;
  onPreview?: () => void;
  request?: typeof fetch;
  apiBase?: string;
  endpoint: string;
  id: string;
  artifact?: string;
  name: string;
  children: string;
  file?: { size: number; mime: string };
  parseFailed?: boolean;
  details?: (dismissMenu: () => void) => ReactNode;
  audioMenu?: (actions: ReactNode) => ReactNode;
  iconOnly?: boolean;
  previewing?: boolean;
  previewFailure?: { detail: string; run(): void };
}) {
  const compact = Boolean(audioMenu);
  const [localFile, setLocalFile] = useState<'source' | 'download'>();
  const downloaded = !!localFile;
  const hasFileActions = !!file && (downloaded || !!details || !!remotePreview);
  const [activeAction, setActiveAction] = useState(''),
    [error, setError] = useState('');
  const [checking, setChecking] = useState(true);
  const showParseFailure = parseFailed && !checking && localFile !== 'source';
  const [status, setStatus] = useState(''),
    [progress, setProgress] = useState({ loaded: 0, total: 0 });
  const busy = !!activeAction,
    downloading = activeAction === 'download';
  const controller = useRef<AbortController | null>(null);
  const downloadCheck = useRef<AbortController | null>(null);
  const failedAction = useRef('download');
  const url =
    apiBase +
    '/api/local-downloads?' +
    new URLSearchParams({ endpoint, id, ...(artifact ? { artifact } : {}) });
  useEffect(() => {
    if (hasBrowserAttachments()) {
      setChecking(false);
      return () => controller.current?.abort();
    }
    setChecking(true);
    setLocalFile(undefined);
    setStatus('');
    setError('');
    const check = () => {
      downloadCheck.current?.abort();
      const pending = new AbortController();
      downloadCheck.current = pending;
      void request(url, { signal: pending.signal })
        .then((r) => r.json())
        .then((value) => {
          if (pending.signal.aborted) return;
          if (value.downloaded !== true) setLocalFile(undefined);
          else setLocalFile(value.source === true ? 'source' : 'download');
        })
        .catch(() => {})
        .finally(() => {
          if (!pending.signal.aborted) setChecking(false);
        });
    };
    const onFocus = () => {
      if (!controller.current) check();
    };
    check();
    window.addEventListener('focus', onFocus);
    return () => {
      downloadCheck.current?.abort();
      controller.current?.abort();
      window.removeEventListener('focus', onFocus);
    };
  }, [url, request]);
  async function action(kind: string) {
    if (busy) return;
    downloadCheck.current?.abort();
    const pending = new AbortController();
    controller.current = pending;
    setActiveAction(kind);
    setError('');
    setProgress({ loaded: 0, total: 0 });
    setStatus(kind === 'download' ? t('preparingDownload') : '');
    try {
      if (hasBrowserAttachments()) {
        const response = await attachmentFetch(
          endpoint,
          attachmentContentPath(id, false, artifact),
          { signal: pending.signal },
        );
        if (!response.ok) throw Error(t('downloadFailed'));
        const blob = await response.blob();
        if (file && !artifact && blob.size !== file.size) throw Error(t('downloadFailed'));
        pending.signal.throwIfAborted();
        downloadBlob(name, blob);
        setStatus('');
        return;
      }
      const response = await request(url + '&action=' + kind, {
        method: 'POST',
        signal: pending.signal,
      });
      if (!response.headers.get('Content-Type')?.includes('application/x-ndjson')) {
        const value = await response.json();
        if (value.downloaded === false) setLocalFile(undefined);
        if (!response.ok) throw new Error(value.error || t('actionFailed'));
        if (value.cancelled) setStatus(commonText('canceled'));
        return;
      }
      const reader = response.body!.getReader(),
        decoder = new TextDecoder();
      let buffer = '',
        complete = false;
      try {
        for (;;) {
          const chunk = await reader.read();
          buffer += decoder.decode(chunk.value, { stream: !chunk.done });
          let end;
          while ((end = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 1);
            if (!line) continue;
            const event = JSON.parse(line);
            if (event.type === 'error') throw new Error(event.error);
            if (event.type === 'progress') {
              setProgress(event);
              setStatus(
                event.total && event.loaded >= event.total
                  ? t('verifyingDownload')
                  : t('downloading'),
              );
            }
            if (event.type === 'complete') {
              complete = true;
              setLocalFile('download');
              setStatus(t('downloaded'));
              onDownloaded?.();
            }
          }
          if (chunk.done) break;
        }
        if (!complete) throw new Error(t('downloadInterruptedTryAgain'));
      } finally {
        await reader.cancel().catch(() => {});
      }
    } catch (e) {
      setStatus(
        kind === 'download'
          ? pending.signal.aborted
            ? t('downloadCanceled')
            : t('downloadFailed')
          : '',
      );
      if (!pending.signal.aborted) {
        failedAction.current = kind;
        setError(
          hasBrowserAttachments()
            ? t('webAttachmentUnavailable')
            : e instanceof Error
              ? e.message
              : t('actionFailed'),
        );
      }
    } finally {
      if (controller.current === pending) {
        controller.current = null;
        setActiveAction('');
      }
    }
  }
  const extension = attachmentExtension(name);
  const fileType = extension.toUpperCase() || commonText('file');
  const primary = downloaded ? commonText('open') : t('download');
  const imageAction = downloaded ? commonText('open') : children;
  const preview = downloaded ? onPreview : remotePreview;
  const canPreview = !!preview;
  const cardAction = checking
    ? t('checkingLocalFile')
    : canPreview
      ? t('previewOnRight')
      : downloaded
        ? t('openInDesktopApp')
        : t('download');
  const feedback = error ? (
    <ChatStatusRow
      title={status || t('unableToOpenFile')}
      detail={file || compact ? `${name} · ${error}` : error}
      tone="error"
      inActions={!!(file || compact)}
      retry={{
        label:
          failedAction.current === 'download'
            ? t('downloadAgain')
            : failedAction.current === 'reveal'
              ? t('reopenContainingFolder')
              : t('reopen'),
        disabled: busy || checking,
        run: () => void action(failedAction.current),
      }}
    />
  ) : previewFailure ? (
    <ChatStatusRow
      title={t('previewUnavailable')}
      detail={`${name} · ${previewFailure.detail}`}
      tone="error"
      inActions
      retry={{ label: t('retryPreview'), run: previewFailure.run }}
    />
  ) : compact && showParseFailure ? (
    <ChatStatusRow title={t('unableToTranscribeAudio')} detail={name} tone="error" inActions />
  ) : null;
  const progressBar = (
    <div className="attachment-download-progress">
      <button
        type="button"
        aria-label={t('cancelDownload')}
        title={t('cancelDownload')}
        onClick={() => controller.current?.abort()}
      >
        <Icon name="chat-close" width="16" height="16" />
      </button>
      {!iconOnly && (
        <>
          <small role="status">
            {status}
            {progress.total > 0 && progress.loaded < progress.total
              ? ` · ${Math.min(99, Math.floor((progress.loaded / progress.total) * 100))}%`
              : ''}
          </small>
          <progress
            aria-label={t('downloadProgressForName', { name })}
            max={progress.total || undefined}
            value={progress.total ? progress.loaded : undefined}
          />
        </>
      )}
    </div>
  );
  return (
    <div className="attachment-download">
      {cover?.(downloaded)}
      {audioMenu ? (
        audioMenu(
          <>
            <button
              type="button"
              data-audio-menu-focus="download"
              disabled={busy || checking}
              onClick={() => void action(downloaded ? 'open' : 'download')}
            >
              <Icon name={downloaded ? 'chat-external-link' : 'chat-download'} />
              <span>{primary}</span>
            </button>
            {downloaded && (
              <button
                type="button"
                data-audio-menu-focus="location"
                disabled={busy}
                onClick={() => void action('reveal')}
              >
                <Icon name="folder" fill="none" stroke="currentColor" strokeWidth="1.7" />
                <span>{t('showInFolder')}</span>
              </button>
            )}
          </>,
        )
      ) : file ? (
        <div className="attachment-file-row">
          <button
            className="attachment-file-main"
            type="button"
            disabled={busy || checking || previewing}
            title={`${name} · ${fileType} · ${formatBytes(file.size)}\n${cardAction}`}
            aria-label={`${canPreview ? commonText('preview') : primary} ${name}`}
            aria-description={`${fileType} · ${formatBytes(file.size)}`}
            onClick={() => (preview ? preview() : void action(downloaded ? 'open' : 'download'))}
          >
            <AttachmentFileInfo name={name} size={file.size} extension={extension} />
            {cover && canPreview && (
              <span className="attachment-preview-open">{commonText('open')}</span>
            )}
          </button>
          {hasFileActions && (
            <ChatActionMenu label={t('fileActionsForName', { name })}>
              {(dismissMenu) => (
                <>
                  {!downloaded && remotePreview && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={busy || checking}
                      onClick={() => void action('download')}
                    >
                      <Icon name="chat-download" />
                      {commonText('downloadOriginal')}
                    </button>
                  )}
                  {downloaded && canPreview && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={busy || checking}
                      onClick={() => void action('open')}
                    >
                      <Icon name="chat-external-link" />
                      {t('openWithDesktopApp')}
                    </button>
                  )}
                  {downloaded && (
                    <button
                      type="button"
                      role="menuitem"
                      disabled={busy}
                      onClick={() => void action('reveal')}
                    >
                      <Icon name="folder" />
                      {t('showInFolder')}
                    </button>
                  )}
                  {details?.(dismissMenu)}
                </>
              )}
            </ChatActionMenu>
          )}
          {!feedback && showParseFailure && (
            <span className="attachment-file-feedback">
              <ErrorIndicator description={t('parseFailedForFile', { name })} />
            </span>
          )}
        </div>
      ) : iconOnly ? (
        <button
          type="button"
          disabled={busy || checking}
          aria-busy={busy || checking}
          aria-label={imageAction}
          title={imageAction}
          onClick={() => void action(downloaded ? 'open' : 'download')}
        >
          <Icon
            name={
              busy || checking ? 'chat-busy' : downloaded ? 'chat-external-link' : 'chat-download'
            }
            width="18"
            height="18"
          />
        </button>
      ) : (
        <button
          type="button"
          disabled={busy || checking}
          onClick={() => void action(downloaded ? 'open' : 'download')}
        >
          {checking ? t('checking') : downloaded ? commonText('open') : children}
        </button>
      )}
      {downloading &&
        (file || compact ? <MessageAction>{progressBar}</MessageAction> : progressBar)}
      {!iconOnly &&
        !downloading &&
        !error &&
        !previewFailure &&
        (previewing || status) &&
        (file || compact ? (
          <MessageAction>
            <small className="message-action-status" role="status">
              {previewing ? t('preparingPreview') : status}
            </small>
          </MessageAction>
        ) : (
          <small role="status">{status}</small>
        ))}
      {feedback}
    </div>
  );
}
