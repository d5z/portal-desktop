import { ChatHostContext } from '../../shared/components/chat-host';
import { useContext } from 'react';
const noChatFrame = { current: null };
import { t } from '../../locales/preview';
import { t as commonText } from '../../shared/locales/common';
import { ErrorIndicator } from '../../shared/components/error-indicator';
import { DrawerPresence } from '../../shared/components/workspace-drawer';
import { LocalFileAction, LocalFilePreviewOpen } from '../../shared/components/local-file-link';
import { homeRecentFiles } from '../../shared/models/home-recent-files';
import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import { localFileReference } from '../../../shared/files/local';
import {
  checkLocalFiles,
  localFileUnavailableMessage,
} from '../../shared/services/local-file-check';
import { localFileChanges } from '../../shared/services/local-file-availability';
import { revealLocalFile } from '../../shared/services/local-file-reveal';
import { FilePreviewPanel, FilePreviewModes } from './file-preview-panel';
import { attachmentPreviewRequest } from '../services/attachment-preview-request';
import { XlsxPreview } from './xlsx-preview';
import { PdfPreview } from './pdf-preview';
import { useEffect, useState, useCallback, useRef, type RefObject, type ReactNode } from 'react';
import { PptxPreview } from './pptx-preview';
import { AttachmentDownload } from '../../shared/components/attachment-download';
import { Markdown } from '../../shared/components/markdown';
import { validFilePreview } from '../lib/file-preview-data';
import { TextFile, FileImage } from './file-preview-content';
type FileView = {
  id: string;
  name: string;
  extension: string;
  blob?: Blob;
  text?: string;
  segments?: { label: string; text: string }[];
  endpoint: string;
  path?: string;
  url?: string;
  openerPort?: MessagePort;
};
export function AttachmentFileViewer({
  frame = noChatFrame,
  children,
  scope,
}: {
  frame?: RefObject<HTMLIFrameElement | null>;
  children?: ReactNode;
  scope?: string;
}) {
  const host = useContext(ChatHostContext);
  const [file, setFile] = useState<FileView | null>(null);
  const [localPath, setLocalPath] = useState<string | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [source, setSource] = useState(false);
  const [localOpenerPort, setLocalOpenerPort] = useState<MessagePort>();
  const [revealError, setRevealError] = useState('');
  const [revealable, setRevealable] = useState(false);
  const sequence = useRef(0);
  const localOpener = useRef<HTMLElement | null>(null);
  const loadLocal = useCallback(
    async (path: string, openerPort?: MessagePort) => {
      const ticket = ++sequence.current;
      setRevealError('');
      setRevealable(false);
      const available = await checkLocalFiles(window.beings, [path]);
      if (ticket !== sequence.current) return;
      setLocalOpenerPort(openerPort);
      setRevealable(
        available[0] === true || available[0] === 'unsupported' || available[0] === 'too-large',
      );
      if (available?.[0] !== true) {
        setFile(null);
        setLocalPath(path);
        setBusy(false);
        setError(localFileUnavailableMessage(available[0]));
        const target = frame.current;
        if (available[0] != null && !target)
          localFileChanges.dispatchEvent(new CustomEvent(path, { detail: available[0] }));
        if (available[0] != null && target?.src)
          target.contentWindow?.postMessage(
            {
              type: 'beings:local-file-unavailable',
              path,
              availability: available[0],
              revision: new URL(target.src).searchParams.get('revision'),
            },
            'beings://chat',
          );
        return;
      }
      setLocalPath(path);
      setFile(null);
      setError('');
      setBusy(true);
      setSource(false);
      setRevealError('');
      try {
        if (!window.beings.previewLocalFile) throw new Error(t('localPreviewUnavailable'));
        const result = await window.beings.previewLocalFile(path);
        if (ticket !== sequence.current) {
          void window.beings.releaseLocalFilePreview?.(result.id);
          return;
        }
        setFile({
          ...result,
          endpoint: '',
          blob: result.bytes
            ? new Blob([new Uint8Array(result.bytes)], { type: result.mime })
            : undefined,
        });
        homeRecentFiles.recordLocal(result);
      } catch {
        if (ticket === sequence.current) setError(t('fileMissingUnreadableOrUnsupported'));
      } finally {
        if (ticket === sequence.current) setBusy(false);
      }
    },
    [frame],
  );
  const openLocal = useCallback(
    (path: string) => {
      localOpener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      void loadLocal(path);
    },
    [loadLocal],
  );
  useEffect(() => {
    sequence.current++;
    setFile(null);
    setLocalPath(null);
    setBusy(false);
    setError('');
  }, [scope]);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  useEffect(() => {
    if (!file?.path) return;
    const id = file.id;
    return () => {
      void window.beings.releaseLocalFilePreview?.(id);
    };
  }, [file?.id, file?.path]);
  const close = useCallback(() => {
    sequence.current++;
    setFile(null);
    setLocalPath(null);
    setBusy(false);
    setError('');
  }, []);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const target = frame.current,
        data = event.data;
      if (
        (!host &&
          (!target?.src ||
            event.source !== target.contentWindow ||
            event.origin !== 'beings://chat')) ||
        !['beings:file-preview', 'beings:local-file-preview', 'beings:local-files-check'].includes(
          data?.type,
        )
      )
        return;
      const source = new URL(host?.source ?? target!.src);
      if (data.revision !== source.searchParams.get('revision')) return;
      if (data.type === 'beings:local-files-check') {
        if (
          typeof data.id !== 'string' ||
          data.id.length > 64 ||
          !Array.isArray(data.paths) ||
          data.paths.length > 64 ||
          !data.paths.every((path: unknown) => typeof path === 'string' && path.length <= 4096)
        )
          return;
        void checkLocalFiles(window.beings, data.paths).then((available) => {
          if (target && frame.current === target && target.src === source.href)
            target.contentWindow?.postMessage(
              {
                type: 'beings:local-files-checked',
                id: data.id,
                revision: data.revision,
                available,
              },
              'beings://chat',
            );
        });
        return;
      }
      if (data.type === 'beings:local-file-preview') {
        const path = localFileReference(data.path);
        if (path) {
          void loadLocal(path, event.ports[0]);
        }
        return;
      }
      if (!validFilePreview(data)) return;
      sequence.current++;
      setLocalPath(null);
      setBusy(false);
      setError('');
      setSource(false);
      setFile({
        ...data,
        endpoint: data.endpoint ?? (source.searchParams.get('history_scope') || ''),
        openerPort: event.ports[0],
      });
    };
    const unsubscribe = host?.subscribe(receive);
    if (!host) window.addEventListener('message', receive);
    const target = frame.current;
    if (target?.src)
      target.contentWindow?.postMessage(
        {
          type: 'beings:local-files-ready',
          revision: new URL(target.src).searchParams.get('revision'),
        },
        'beings://chat',
      );
    return () => {
      unsubscribe?.();
      window.removeEventListener('message', receive);
    };
  }, [frame, host, loadLocal]);
  const request = useCallback<typeof fetch>(
    async (input, init) => {
      const target = frame.current;
      if ((!target?.contentWindow && !host) || !file) throw new Error(t('conversationClosed'));
      return attachmentPreviewRequest(target, file, input, init);
    },
    [frame, host, file],
  );
  const name = file?.name || localPath?.split(/[\\/]/).pop() || '';
  const html = !!file && ['html', 'htm'].includes(file.extension);
  const reveal = async () => {
    if (!localPath) return;
    const ticket = sequence.current;
    const message = await revealLocalFile(window.beings, file?.path || localPath);
    if (ticket === sequence.current) setRevealError(message);
  };
  return (
    <LocalFileAction.Provider value={openLocal}>
      <LocalFilePreviewOpen.Provider value={!!localPath}>{children}</LocalFilePreviewOpen.Provider>
      <DrawerPresence open={!!(file || localPath)}>
        {(file || localPath) && (
          <FilePreviewPanel
            key={localPath || file?.id}
            name={name}
            path={file?.path || localPath || undefined}
            onClose={close}
            portal
            openerElement={localPath && !localOpenerPort ? localOpener.current : undefined}
            openerPort={localPath ? localOpenerPort : file?.openerPort}
            actions={
              <>
                {file && (
                  <FilePreviewModes
                    extension={file.extension}
                    source={source}
                    onChange={setSource}
                  />
                )}
                {localPath && (
                  <IconButton
                    className="file-preview-icon"
                    label={commonText('refresh')}
                    disabled={busy}
                    onClick={() => void loadLocal(localPath, localOpenerPort)}
                  >
                    <Icon
                      name="refresh-library"
                      width="18"
                      height="18"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    />
                  </IconButton>
                )}
                {localPath && revealable && (
                  <IconButton
                    className="file-preview-icon"
                    label={t('showInFolder')}
                    onClick={() => void reveal()}
                  >
                    <Icon
                      name="directory"
                      width="18"
                      height="18"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    />
                  </IconButton>
                )}
              </>
            }
          >
            {file && !localPath && (
              <div className="client-file-actions">
                <span>
                  {file.segments
                    ? t('contentPreviewOriginalFormattingMayDiffer')
                    : t('originalFilePreview')}
                </span>
                <AttachmentDownload
                  key={JSON.stringify([file.endpoint, file.id])}
                  request={request}
                  endpoint={file.endpoint}
                  id={file.id}
                  name={file.name}
                >
                  {commonText('downloadOriginal')}
                </AttachmentDownload>
              </div>
            )}
            {localPath && html && !source && (
              <div className="client-file-actions file-preview-notice">
                <Icon
                  name="chat-info"
                  width="15"
                  height="15"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                />
                <span>{t('previewUnsaved')}</span>
              </div>
            )}
            {localPath && revealError && (
              <ErrorIndicator
                description={revealError}
                retry={{ label: t('reopenContainingFolder'), run: () => void reveal() }}
              />
            )}
            {busy && (
              <div className="client-file-body" role="status">
                {t('readingLocalFile')}
              </div>
            )}
            {error && (
              <div className="client-file-body">
                <ErrorIndicator
                  description={error}
                  retry={
                    localPath
                      ? { label: t('retry'), run: () => void loadLocal(localPath, localOpenerPort) }
                      : undefined
                  }
                />
              </div>
            )}
            {file &&
              (html && !source ? (
                <iframe
                  key={file.id}
                  title={t('htmlPreview')}
                  sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
                  referrerPolicy="no-referrer"
                  src={file.url}
                />
              ) : file.blob?.type.startsWith('image/') ? (
                <FileImage blob={file.blob} name={file.name} />
              ) : file.extension === 'xlsx' ? (
                <XlsxPreview key={file.id} blob={file.blob!} />
              ) : file.extension === 'pptx' ? (
                <PptxPreview key={file.id} blob={file.blob!} />
              ) : file.extension === 'pdf' ? (
                <PdfPreview key={file.id} blob={file.blob!} />
              ) : (
                <div className="client-file-body">
                  {file.segments ? (
                    file.segments.map((s, i) => (
                      <section key={i}>
                        {s.label && <h3>{s.label}</h3>}
                        <Markdown content={s.text} intelligentUI={false} />
                      </section>
                    ))
                  ) : (
                    <TextFile source={source} extension={file.extension} text={file.text || ''} />
                  )}
                </div>
              ))}
          </FilePreviewPanel>
        )}
      </DrawerPresence>
    </LocalFileAction.Provider>
  );
}
