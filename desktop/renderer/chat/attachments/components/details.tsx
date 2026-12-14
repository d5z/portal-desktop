import { t } from '../../../shared/locales/attachments';
import { createPortal } from 'react-dom';
import { Dialog } from '../../../shared/components/dialog';
import { ErrorIndicator } from '../../../shared/components/error-indicator';
import { Icon } from '../../../shared/icons/icon';
import { AttachmentDownload } from '../../../shared/components/attachment-download';
import { useContext, useEffect, useRef, useState } from 'react';
import { ChatOverlayRoot } from '../../../shared/components/chat-host';
import type { AttachmentPart } from '../services/messages';
import { parsedPage, type ParsedSegment } from '../services/view';
function locationLabel(location: ParsedSegment['location'], index: number) {
  if (location?.page != null && Number.isFinite(location.page))
    return t('pagePage', { page: location.page });
  if (location?.start_seconds != null && Number.isFinite(location.start_seconds)) {
    const time = (seconds: number) =>
      `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
    return `${time(location.start_seconds)}${location.end_seconds != null && Number.isFinite(location.end_seconds) ? ' – ' + time(location.end_seconds) : ''}`;
  }
  return t('sectionValue', { value: index + 1 });
}
export function AttachmentDetails({
  part,
  endpoint,
  dismissMenu,
}: {
  part: AttachmentPart;
  endpoint: string;
  dismissMenu(): void;
}) {
  const overlayRoot = useContext(ChatOverlayRoot);
  const [open, setOpen] = useState(false),
    [segments, setSegments] = useState<ParsedSegment[]>([]),
    [cursor, setCursor] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [report, setReport] = useState<string | undefined>(part.progress?.report?.artifact_id);
  const controller = useRef(new AbortController());
  const seen = useRef(new Set<string>());
  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    return () => current.abort();
  }, []);
  const load = async () => {
    if (busy || !part.parse_result_id) return;
    setBusy(true);
    setError('');
    try {
      const page = await parsedPage(
        endpoint,
        part.attachment_id,
        part.parse_result_id,
        loaded ? cursor : null,
        controller.current.signal,
      );
      if (controller.current.signal.aborted) return;
      if (page.next_cursor && seen.current.has(page.next_cursor))
        throw new Error(t('duplicatePageInParsedContent'));
      if (page.next_cursor) seen.current.add(page.next_cursor);
      setSegments((old) => [...old, ...page.segments]);
      setCursor(page.next_cursor);
      setLoaded(true);
      if (page.report) setReport(page.report);
    } catch (e) {
      if (!controller.current.signal.aborted)
        setError(e instanceof Error ? e.message : t('loadingFailed'));
    } finally {
      if (!controller.current.signal.aborted) setBusy(false);
    }
  };
  const close = () => setOpen(false);
  return (
    <>
      <button
        type="button"
        role="menuitem"
        aria-haspopup="dialog"
        onClick={() => {
          dismissMenu();
          setOpen(true);
          if (!loaded) void load();
        }}
      >
        {t('viewParsedContent')}
      </button>
      {open &&
        createPortal(
          <Dialog
            className="attachment-details attachment-details-dialog"
            open
            onClose={close}
            aria-label={t('parsedContent')}
          >
            <header>
              <div>
                <strong>{t('parsedContent')}</strong>
                <small title={part.name}>{part.name}</small>
              </div>
              <button type="button" aria-label={t('closeParsedContent')} onClick={close}>
                <Icon name="chat-close" width="16" height="16" />
              </button>
            </header>
            <div
              className="attachment-details-content"
              role="region"
              aria-label={t('parsingResults')}
              tabIndex={0}
            >
              {segments.map((s, i) => (
                <div className="attachment-segment" key={i}>
                  <small>{locationLabel(s.location, i)}</small>
                  <pre>{s.text}</pre>
                </div>
              ))}
              {error ? (
                <ErrorIndicator
                  description={error}
                  retry={{ label: t('retry'), disabled: busy, run: () => void load() }}
                />
              ) : (
                (!loaded || cursor) && (
                  <button type="button" disabled={busy} onClick={() => void load()}>
                    {busy ? t('reading') : t('showMore')}
                  </button>
                )
              )}
              {loaded && !cursor && <p>{t('allCurrentResultsShown')}</p>}
              {report && (
                <AttachmentDownload
                  endpoint={endpoint}
                  id={part.attachment_id}
                  artifact={report}
                  name="content.md"
                >
                  {t('downloadAllParsedContent')}
                </AttachmentDownload>
              )}
            </div>
          </Dialog>,
          overlayRoot ?? document.body,
        )}
    </>
  );
}
