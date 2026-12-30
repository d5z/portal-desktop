import { HomeFilePreview } from '../../../shared/components/being-file-cover';
import { localFileChunkSize } from '../../../../shared/files/local';
import {
  detectTextEncoding,
  mayPreviewAsText,
  textPreviewProbeSize,
  type TextPreviewEncoding,
} from '../../../../shared/files/text-preview';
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
  const officeOrPdf = ['pdf', 'docx', 'xlsx', 'pptx'].includes(extension);
  const supported = officeOrPdf || ['txt', 'md', 'csv', 'json'].includes(extension);
  const localPreview = previews?.openAttachment
    ? supported
    : officeOrPdf || (!/^(image|audio|video)\//i.test(part.mime) && mayPreviewAsText(part.name));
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
        encoding: TextPreviewEncoding | undefined,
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
        if (remote && !['pdf', 'pptx', 'xlsx'].includes(extension) && part.size > 2 * 1024 * 1024)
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
        } else if (remote || previews?.openAttachment) text = await response.text();
        else {
          const content = await response.blob();
          const chunked = content.size > localFileChunkSize;
          const probe = chunked ? content.slice(0, textPreviewProbeSize) : content;
          const bytes = new Uint8Array(await probe.arrayBuffer());
          controller.current.signal.throwIfAborted();
          const detected = detectTextEncoding(bytes, content.size);
          if (!detected) throw new Error(commonText('unsupportedPreviewHint'));
          if (chunked) {
            blob = content.slice(0, content.size, 'text/plain');
            encoding = detected;
          } else text = new TextDecoder(detected).decode(bytes);
        }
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
          extension: supported ? extension : 'txt',
          encoding,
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
    <AttachmentDownload
      onDownloaded={() => setError('')}
      endpoint={endpoint}
      id={part.attachment_id}
      name={part.name}
      file={{ size: part.size, mime: part.mime }}
      parseFailed={part.parse_status === 'failed'}
      remotePreview={remotePreview}
      onPreview={localPreview ? () => void preview() : undefined}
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
  );
}
