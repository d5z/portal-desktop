import {
  BeingFileCover,
  HomeFilePreview,
  useDeliveryViewport,
} from '../../../shared/components/being-file-cover';
import { MAX_HOME_PREVIEW } from '../../../../shared/home/api';
import { t } from '../../../shared/locales/attachments';
import { t as commonText } from '../../../shared/locales/common';
import { ChatHostContext } from '../../../shared/components/chat-host';
import { useContext, useEffect, useRef, useState } from 'react';
import type { AttachmentPart } from '../services/messages';
import {
  attachmentFetch,
  attachmentContentPath,
} from '../../../shared/services/attachment-transport';
import { parsedPage } from '../services/view';
import {
  AttachmentDownload,
  useAttachmentDownloadBridge,
} from '../../../shared/components/attachment-download';
import { AttachmentDetails } from './details';
import { postFilePreview } from '../../../shared/services/file-preview-bridge';
export function AttachmentFilePreview({
  part,
  endpoint,
  showExcerpt,
}: {
  part: AttachmentPart;
  showExcerpt?: boolean;
  endpoint: string;
}) {
  const host = useContext(ChatHostContext);
  const previews = useContext(HomeFilePreview);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const retryRemote = useRef(false);
  const controller = useRef(new AbortController());
  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    return () => current.abort();
  }, []);
  useAttachmentDownloadBridge(endpoint, part.attachment_id);
  const extension = part.name.split('.').pop()?.toLowerCase() || '';
  const supported = ['pdf', 'txt', 'md', 'csv', 'json', 'docx', 'xlsx', 'pptx'].includes(extension);
  const inline =
    showExcerpt &&
    document.documentElement.dataset.chatHost === 'desktop' &&
    (supported || ['ts', 'js', 'html', 'py', 'css'].includes(extension));
  const remotePreview =
    previews &&
    supported &&
    part.size <= MAX_HOME_PREVIEW &&
    (extension !== 'docx' || part.parse_result_id)
      ? () => void preview(true)
      : undefined;
  async function preview(remote = false) {
    if (busy) return;
    retryRemote.current = remote;
    const opener = document.activeElement as HTMLElement | null;
    setBusy(true);
    setError('');
    try {
      let blob: Blob | undefined,
        text: string | undefined,
        segments: { text: string; label: string }[] | undefined;
      if (extension === 'docx') {
        if (!part.parse_result_id)
          throw new Error(
            part.parse_status === 'failed' ? t('parseFailedHint') : t('processingHint'),
          );
        segments = [];
        let cursor: string | null = null;
        const seen = new Set<string>();
        let total = 0;
        do {
          const page = await parsedPage(
            endpoint,
            part.attachment_id,
            part.parse_result_id,
            cursor,
            controller.current.signal,
          );
          for (const segment of page.segments) {
            total += segment.text.length;
            if (total > 8_000_000) throw new Error(t('contentTooLargeDownloadTheFull'));
            segments.push({
              text: segment.text,
              label: segment.location?.page ? t('pagePage', { page: segment.location.page }) : '',
            });
          }
          cursor = page.next_cursor;
          if (cursor) {
            if (seen.has(cursor) || seen.size >= 200)
              throw new Error(t('paginationErrorDownloadTheOriginal'));
            seen.add(cursor);
          }
        } while (cursor);
      } else {
        if (!['pdf', 'pptx', 'xlsx'].includes(extension) && part.size > 2 * 1024 * 1024)
          throw new Error(t('textLimitHint'));
        const response = remote
          ? await attachmentFetch(endpoint, attachmentContentPath(part.attachment_id), {
              signal: controller.current.signal,
            })
          : await fetch(
              'beings://chat/api/local-downloads?' +
                new URLSearchParams({ endpoint, id: part.attachment_id, action: 'content' }),
              { signal: controller.current.signal },
            );
        if (!response.ok) {
          window.dispatchEvent(new Event('focus'));
          throw new Error(
            response.status === 409 ? t('localFileChanged') : t('unableToReadLocalFileTry'),
          );
        }
        if (extension === 'xlsx') {
          blob = new Blob([await response.blob()], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          });
        } else if (extension === 'pptx') {
          blob = new Blob([await response.blob()], {
            type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          });
        } else if (extension === 'pdf') {
          blob = await response.blob();
          if (!(await blob.slice(0, 5).text()).startsWith('%PDF-'))
            throw new Error(t('invalidPdf'));
          blob = new Blob([blob], { type: 'application/pdf' });
        } else text = await response.text();
      }
      if (previews?.openAttachment) {
        const data =
          blob ?? new Blob([text ?? segments?.map((segment) => segment.text).join('\n') ?? '']);
        await previews.openAttachment(
          segments ? part.name + '.txt' : part.name,
          data,
          controller.current.signal,
          !blob,
        );
        return;
      }
      postFilePreview(
        {
          type: 'beings:file-preview',
          id: part.attachment_id,
          name: part.name,
          endpoint,
          extension,
          blob,
          text,
          segments,
        },
        opener,
        host,
      );
    } catch (e) {
      if (!controller.current.signal.aborted)
        setError(e instanceof Error ? e.message : t('previewFailed'));
    } finally {
      if (!controller.current.signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      <AttachmentDownload
        cover={
          inline
            ? (downloaded) =>
                downloaded && previews && extension !== 'docx' && part.size <= MAX_HOME_PREVIEW ? (
                  <LocalCover
                    key={JSON.stringify([endpoint, part.attachment_id])}
                    part={part}
                    endpoint={endpoint}
                    extension={extension}
                    busy={busy}
                    open={supported ? () => void preview() : undefined}
                  />
                ) : (
                  part.parse_status === 'ready' &&
                  part.parse_result_id && (
                    <FileExcerpt
                      key={JSON.stringify([endpoint, part.attachment_id, part.parse_result_id])}
                      endpoint={endpoint}
                      id={part.attachment_id}
                      result={part.parse_result_id}
                      extension={extension}
                      open={downloaded && supported ? () => void preview() : remotePreview}
                      busy={busy}
                      name={part.name}
                    />
                  )
                )
            : undefined
        }
        onDownloaded={() => setError('')}
        endpoint={endpoint}
        id={part.attachment_id}
        name={part.name}
        file={{ size: part.size, mime: part.mime, parseFailed: part.parse_status === 'failed' }}
        remotePreview={remotePreview}
        onPreview={supported ? () => void preview() : undefined}
        previewing={busy}
        previewFailure={
          error ? { detail: error, run: () => void preview(retryRemote.current) } : undefined
        }
        details={
          part.parse_result_id
            ? (dismissMenu) => (
                <AttachmentDetails
                  key={JSON.stringify([endpoint, part.attachment_id, part.parse_result_id])}
                  part={part}
                  endpoint={endpoint}
                  dismissMenu={dismissMenu}
                />
              )
            : undefined
        }
      >
        {commonText('downloadOriginal')}
      </AttachmentDownload>
    </>
  );
}

// Fetch only the first parsed page of a visible file. The original still opens on demand.
function FileExcerpt({
  endpoint,
  id,
  result,
  extension,
  open,
  busy,
  name,
}: {
  open?: () => void;
  busy: boolean;
  name: string;
  endpoint: string;
  id: string;
  result: string;
  extension: string;
}) {
  const [text, setText] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void parsedPage(endpoint, id, result, null, controller.signal).then(
      (page) => {
        if (!controller.signal.aborted)
          setText(
            page.segments
              .map((segment) => segment.text.slice(0, 480))
              .join('\n')
              .trim()
              .slice(0, 480),
          );
      },
      () => {
        /* The original file remains available without a summary. */
      },
    );
    return () => controller.abort();
  }, [endpoint, id, result]);
  if (!text) return null;
  if (open)
    return (
      <button
        className="file-excerpt"
        data-format={extension}
        type="button"
        disabled={busy}
        aria-label={commonText('previewFileName', { name })}
        tabIndex={-1}
        onClick={open}
      >
        {text}
      </button>
    );
  return (
    <div className="file-excerpt" data-format={extension} aria-hidden="true">
      {text}
    </div>
  );
}

function LocalCover({
  part,
  endpoint,
  extension,
  busy,
  open,
}: {
  part: AttachmentPart;
  endpoint: string;
  extension: string;
  busy: boolean;
  open?: () => void;
}) {
  const { ref, visible } = useDeliveryViewport<HTMLDivElement>();
  const [blob, setBlob] = useState<Blob>();
  const [count, report] = useState<number>();
  const id = part.attachment_id;
  useEffect(() => {
    if (!visible) {
      setBlob(undefined);
      return;
    }
    const controller = new AbortController();
    void fetch(
      'beings://chat/api/local-downloads?' +
        new URLSearchParams({ endpoint, id, action: 'content' }),
      { signal: controller.signal },
    )
      .then((response) => (response.ok ? response.blob() : undefined))
      .then((value) => {
        if (!controller.signal.aborted) setBlob(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setBlob(undefined);
      });
    return () => controller.abort();
  }, [visible, endpoint, id]);
  return (
    <div ref={ref} className="attachment-local-cover">
      {visible && blob && count !== 0 && (
        <>
          <BeingFileCover
            file={{ path: id, name: part.name, size: part.size }}
            blob={blob}
            ext={extension}
            count={count}
            report={report}
          />
          {open && (
            <button
              type="button"
              disabled={busy}
              onClick={open}
              aria-label={commonText('previewFileName', { name: part.name })}
            />
          )}
        </>
      )}
    </div>
  );
}
