import { ChatHostContext } from '../../shared/components/chat-host';
import { useContext } from 'react';
const noChatFrame = { current: null };
import { t } from '../../locales/preview';
import { t as commonText } from '../../shared/locales/common';
import { DrawerPresence } from '../../shared/components/workspace-drawer';
import {
  LocalFileAction,
  LocalFileDirectory,
  LocalFilePreviewOpen,
  type SnapshotForSource,
} from '../../shared/components/local-file-context';
import { homeRecentFiles } from '../../shared/models/home-recent-files';
import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import { workResultFileResource } from '../../../shared/work/location';
import { localDirectoryReference, localFileReference } from '../../../shared/files/local';
import { previewFileReference } from '../../../shared/files/local';
import type { TextPreviewEncoding } from '../../../shared/files/text-preview';
import { localPreviewReference } from '../../shared/services/file-preview-bridge';
import {
  checkLocalFiles,
  localFileUnavailableMessage,
  type LocalFileAvailability,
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
import { deliveryLinkKey } from '../../shared/components/markdown/links';
import { PagedTextFile } from './paged-text-file';
import { localOfficeBlob } from '../lib/local-office';
import { localArchiveText, readLocalArchive } from '../lib/local-archive';
import { validFilePreview } from '../lib/file-preview-data';
import { TextFile, FileImage } from './file-preview-content';
import styles from './attachment-file-viewer.module.scss';

type LocalTarget = {
  reference: string;
  snapshotUrl?: string;
  snapshotForSource?: SnapshotForSource;
  openerPort?: MessagePort;
};
type FileView = {
  id: string;
  name: string;
  extension: string;
  blob?: Blob;
  chunkedSize?: number;
  encoding?: TextPreviewEncoding;
  mime?: string;
  text?: string;
  hasTrackedChanges?: boolean;
  links?: ReadonlyMap<string, string>;
  snapshotForSource?: SnapshotForSource;
  sha256?: string;
  segments?: { label: string; text: string }[];
  endpoint: string;
  path?: string;
  url?: string;
  openerPort?: MessagePort;
};
export function AttachmentFileViewer({
  frame = noChatFrame,
  workRequest,
  isLegacyAcceptedFile,
  children,
  scope,
}: {
  workRequest?: (resource: string) => Promise<{
    path: string;
    links?: [string, string][];
    acceptedSha256?: string;
  }>;
  isLegacyAcceptedFile?: (url: string) => boolean;
  frame?: RefObject<HTMLIFrameElement | null>;
  children?: ReactNode;
  scope?: string;
}) {
  const host = useContext(ChatHostContext);
  const [file, setFile] = useState<FileView | null>(null);
  const [local, setLocal] = useState<LocalTarget>(),
    [error, setError] = useState<string | { oversized: string }>(''),
    [busy, setBusy] = useState(false),
    [source, setSource] = useState(false);
  const localReference = local?.reference;
  const localOpenerPort = local?.openerPort;
  const [acceptance, setAcceptance] = useState<{ sha256?: string; snapshotUrl?: string }>();
  const snapshotUrl = acceptance?.snapshotUrl;
  const [revealError, setRevealError] = useState('');
  const [revealPath, setRevealPath] = useState<string>();
  const sequence = useRef(0);
  const localId = useRef<string | undefined>(undefined);
  const [navigated, setNavigated] = useState(false);
  useEffect(
    () =>
      window.beings.onLocalPreviewNavigated?.((id) => {
        if (id === localId.current) setNavigated(true);
      }),
    [],
  );
  const localOpener = useRef<HTMLElement | null>(null);
  const cancelPreview = useCallback(() => {
    sequence.current++;
    if (localId.current) void window.beings.releaseLocalFilePreview?.(localId.current);
    localId.current = undefined;
  }, []);
  useEffect(
    () =>
      window.beings.onLocalPreviewFailed?.((id) => {
        if (id !== localId.current) return;
        cancelPreview();
        setFile(null);
        setBusy(false);
        setError(t('localReadFailed'));
      }),
    [cancelPreview],
  );
  const loadLocal = useCallback(
    async (target: LocalTarget) => {
      const { reference, snapshotUrl, snapshotForSource } = target;
      cancelPreview();
      const ticket = sequence.current;
      setRevealError('');
      setRevealPath(undefined);
      setLocal(target);
      setAcceptance(undefined);
      setNavigated(false);
      setFile(null);
      setError('');
      setBusy(true);
      setSource(false);
      const resource = workResultFileResource(snapshotUrl || reference);
      let path = reference;
      let links: FileView['links'];
      let siblingSnapshot: SnapshotForSource | undefined;
      let acceptedSha256: string | undefined;
      const readDelivery = async (resource: string, originalUrl?: string) => {
        if (!workRequest) throw new Error(t('localPreviewUnavailable'));
        const result = await workRequest(resource);
        // An original keeps live links. Only siblings in this delivery have snapshots.
        if (originalUrl && result.links) {
          const siblings = new Map(result.links);
          siblingSnapshot = (source) => siblings.get(deliveryLinkKey(source));
        }
        // Without a digest, only the accepted delivery in the ledger can identify a snapshot.
        if (
          ticket === sequence.current &&
          (result.acceptedSha256 || isLegacyAcceptedFile?.(originalUrl || reference))
        )
          setAcceptance({ sha256: result.acceptedSha256, snapshotUrl: originalUrl });
        return result;
      };
      if (resource) {
        try {
          const result = await readDelivery(resource, snapshotUrl);
          if (ticket !== sequence.current) return;
          acceptedSha256 = result.acceptedSha256;
          // Keep project-relative links and HTML assets rooted at the original.
          if (!snapshotUrl) {
            const archived = previewFileReference(result.path);
            if (!archived) throw new Error(t('fileMissingUnreadableOrUnsupported'));
            path = archived;
            links = new Map(result.links);
          }
        } catch (error) {
          if (ticket !== sequence.current) return;
          setBusy(false);
          setError(
            error instanceof Error ? error.message : t('fileMissingUnreadableOrUnsupported'),
          );
          return;
        }
      }
      const unavailable = (reason: LocalFileAvailability) => {
        if (ticket !== sequence.current) return;
        setBusy(false);
        const message = localFileUnavailableMessage(reason);
        setError(
          reason === 'too-large' || (reason && typeof reason === 'object')
            ? { oversized: message }
            : message,
        );
        if (reason == null) return;
        const target = frame.current;
        if (!target) localFileChanges.dispatchEvent(new CustomEvent(path, { detail: reason }));
        if (target?.src)
          target.contentWindow?.postMessage(
            {
              type: 'beings:local-file-unavailable',
              path,
              availability: reason,
              revision: new URL(target.src).searchParams.get('revision'),
            },
            'beings://chat',
          );
      };
      const [available] = await checkLocalFiles(window.beings, [path]);
      if (ticket !== sequence.current) return;
      if (
        available === true ||
        available === 'unsupported' ||
        available === 'too-large' ||
        (available && typeof available === 'object')
      )
        setRevealPath(path);
      if (available !== true) return unavailable(available);
      try {
        if (!window.beings.previewLocalFile) throw new Error(t('localPreviewUnavailable'));
        const verify = !!(snapshotForSource || acceptedSha256);
        const result = await window.beings.previewLocalFile(
          path,
          verify && window.beings.hashLocalFilePreview ? 'inline' : verify,
        );
        if (result === 'unsupported') return unavailable(result);
        if (ticket !== sequence.current) {
          void window.beings.releaseLocalFilePreview?.(result.id);
          return;
        }
        // Own the ID even while the alias's delivery metadata is in flight.
        localId.current = result.id;
        // A card selects a delivery even after a rename or symlink replacement.
        // Only an unbound alias follows the resolved path on every read.
        const resolved = resource ? undefined : snapshotForSource?.(result.path);
        const delivery = workResultFileResource(resolved);
        if (delivery) {
          acceptedSha256 = (await readDelivery(delivery, resolved)).acceptedSha256;
          if (ticket !== sequence.current) return;
        }
        // A large file needs a full scan only when there is a recorded digest.
        // Publish its ID first, so closing the drawer can cancel verification.
        let { sha256 } = result;
        if (acceptedSha256 && result.chunkedSize && !sha256) {
          sha256 = await window.beings.hashLocalFilePreview!(result.id);
          if (ticket !== sequence.current) return;
        }
        if (resource && !snapshotUrl && acceptedSha256 && sha256 !== acceptedSha256) {
          cancelPreview();
          setError(t(sha256 ? 'snapshotMismatch' : 'snapshotUnverified'));
          setBusy(false);
          return;
        }
        const { bytes, extension, ...metadata } = result;
        const { id, chunkedSize, mime } = result;
        let archive: Pick<FileView, 'text' | 'hasTrackedChanges'> | undefined;
        let blob: Blob | undefined;
        if (extension === 'docx' || extension === 'zip') {
          const preview = bytes
            ? localArchiveText(bytes, extension)
            : await readLocalArchive(id, chunkedSize!, extension);
          archive = typeof preview === 'string' ? { text: preview } : preview;
        } else if (bytes) {
          blob = new Blob([new Uint8Array(bytes)], { type: mime });
        } else if (extension === 'xlsx' || extension === 'pptx') {
          blob = await localOfficeBlob(id, chunkedSize!, extension, mime!);
        }
        if (ticket !== sequence.current) return;
        setFile({
          ...metadata,
          ...archive,
          sha256,
          links,
          snapshotForSource: siblingSnapshot,
          extension,
          endpoint: '',
          blob,
        });
        homeRecentFiles.recordLocal(result);
      } catch {
        if (ticket !== sequence.current) return;
        cancelPreview();
        setError(t('fileMissingUnreadableOrUnsupported'));
      }
      setBusy(false);
    },
    [cancelPreview, frame, workRequest, isLegacyAcceptedFile],
  );
  const openLocal = useCallback(
    (reference: string, snapshotUrl?: string, snapshotForSource?: SnapshotForSource) => {
      localOpener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      void loadLocal({ reference, snapshotUrl, snapshotForSource });
    },
    [loadLocal],
  );
  const close = useCallback(() => {
    cancelPreview();
    setFile(null);
    setLocal(undefined);
    setBusy(false);
    setError('');
  }, [cancelPreview]);
  useEffect(() => {
    close();
    return cancelPreview;
  }, [scope, close, cancelPreview]);
  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const target = frame.current,
        data = event.data;
      if (
        (!host &&
          (!target?.src ||
            event.source !== target.contentWindow ||
            event.origin !== 'beings://chat')) ||
        ![
          'beings:file-preview',
          'beings:local-file-preview',
          'beings:local-files-check',
          'beings:local-directory-open',
          'beings:local-file-copy-path',
        ].includes(data?.type)
      )
        return;
      const source = new URL(host?.source ?? target!.src);
      if (data.revision !== source.searchParams.get('revision')) return;
      const directory = data.type === 'beings:local-directory-open';
      if (directory || data.type === 'beings:local-file-copy-path') {
        const port = event.ports[0];
        if (!port) return;
        const path = directory ? localDirectoryReference(data.path) : localFileReference(data.path);
        const action = directory
          ? window.beings.openLocalDirectory
          : window.beings.copyLocalFilePath;
        if (!path || !action) {
          port.postMessage(null);
          return;
        }
        void action(path).then(
          (result) => port.postMessage(result),
          () => port.postMessage(directory ? { ok: false, reason: 'unavailable' } : null),
        );
        return;
      }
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
        const path = localPreviewReference(data.path, data.snapshotUrl);
        if (!path) return;
        void loadLocal({
          reference: path,
          snapshotUrl: data.snapshotUrl,
          openerPort: event.ports[0],
        });
        return;
      }
      if (!validFilePreview(data)) return;
      cancelPreview();
      setLocal(undefined);
      setBusy(false);
      setError('');
      setSource(false);
      setFile({
        id: data.id,
        name: data.name,
        extension: data.extension,
        encoding: data.encoding,
        blob: data.blob,
        text: data.text,
        segments: data.segments,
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
  }, [cancelPreview, frame, host, loadLocal]);
  const request = useCallback<typeof fetch>(
    async (input, init) => {
      const target = frame.current;
      if ((!target?.contentWindow && !host) || !file) throw new Error(t('conversationClosed'));
      return attachmentPreviewRequest(target, file, input, init);
    },
    [frame, host, file],
  );
  const resultFile = workResultFileResource(localReference);
  const localPath = file?.path || (resultFile ? undefined : localReference);
  const name =
    file?.name || (resultFile ? t('workResultFile') : localPath?.split(/[\\/]/).pop()) || '';
  const html = !!file && ['html', 'htm'].includes(file.extension);
  const textSize =
    file?.blob?.type === 'text/plain'
      ? file.blob.size
      : file && !file.mime
        ? file.chunkedSize
        : undefined;
  const openChild = (reference: string) =>
    void loadLocal({
      reference,
      snapshotUrl: file?.snapshotForSource?.(reference),
      snapshotForSource: file?.snapshotForSource,
      openerPort: localOpenerPort,
    });
  const reveal = async () => {
    if (!revealPath) return;
    const ticket = sequence.current;
    const message = await revealLocalFile(window.beings, file?.path || revealPath);
    if (ticket === sequence.current) setRevealError(message);
  };
  return (
    <LocalFileAction.Provider value={openLocal}>
      <LocalFilePreviewOpen.Provider value={!!localReference}>
        {children}
      </LocalFilePreviewOpen.Provider>
      <DrawerPresence open={!!(file || localReference)}>
        {(file || localReference) && (
          <FilePreviewPanel
            key={localReference ? 'local' : file?.id}
            name={name}
            path={localPath || undefined}
            onClose={close}
            portal
            openerElement={localReference && !localOpenerPort ? localOpener.current : undefined}
            openerPort={localReference ? localOpenerPort : file?.openerPort}
            actions={
              <>
                {file && !(textSize && ['csv', 'json'].includes(file.extension)) && (
                  <FilePreviewModes
                    extension={file.extension}
                    source={source}
                    onChange={(next) => {
                      // Switching back from the pinned source mounts a fresh main frame.
                      if (source && !next) setNavigated(false);
                      setSource(next);
                    }}
                  />
                )}
                {localReference && (
                  <IconButton
                    className="file-preview-icon"
                    label={commonText('refresh')}
                    disabled={busy}
                    onClick={() => void loadLocal(local)}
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
                {localReference && revealPath && (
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
            {file && !localReference && (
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
            {local && acceptance && (file || snapshotUrl) && !busy && (source || !navigated) && (
              <div className="client-file-actions file-preview-notice" role="status">
                {snapshotUrl ? (
                  <>
                    <span>
                      {!acceptance.sha256 || !file?.sha256
                        ? t('originalUnverified')
                        : t(
                            file.sha256 === acceptance.sha256
                              ? 'originalMatches'
                              : 'originalChanged',
                          )}
                    </span>
                    <button
                      className="chat-local-file-link"
                      type="button"
                      onClick={() =>
                        void loadLocal({ reference: snapshotUrl, openerPort: localOpenerPort })
                      }
                    >
                      {t('viewAcceptedSnapshot')}
                    </button>
                  </>
                ) : (
                  t(acceptance.sha256 ? 'acceptedSnapshot' : 'snapshotUnverified')
                )}
              </div>
            )}
            {localReference && file?.extension === 'docx' && file.hasTrackedChanges && (
              <div className="client-file-actions file-preview-notice" role="status">
                {t('wordTrackedChanges')}
              </div>
            )}
            {localReference && file?.extension === 'docx' && (
              <div className="client-file-actions">
                {t('contentPreviewOriginalFormattingMayDiffer')}
              </div>
            )}
            {localReference && file?.extension === 'zip' && (
              <div className="client-file-actions">{t('archiveEntries')}</div>
            )}
            {localReference && html && !source && (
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
            {localReference && revealError && (
              <div className={`client-file-actions ${styles.error}`}>
                <span role="alert">{revealError}</span>
                <button type="button" onClick={() => void reveal()}>
                  {t('reopenContainingFolder')}
                </button>
              </div>
            )}
            {busy && (
              <div className="client-file-body" role="status">
                {t('readingLocalFile')}
              </div>
            )}
            {typeof error === 'object' && (
              <div className="client-file-body">
                <section>
                  <p role="status">{error.oversized}</p>
                  <button type="button" className="secondary" onClick={() => void reveal()}>
                    {t('showInFolder')}
                  </button>
                </section>
              </div>
            )}
            {typeof error === 'string' && error && (
              <div className="client-file-body">
                <div className={styles.error}>
                  <span role="alert">{error}</span>
                  {local && (
                    <button type="button" onClick={() => void loadLocal(local)}>
                      {t('retry')}
                    </button>
                  )}
                </div>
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
              ) : file.url && file.mime?.startsWith('image/') ? (
                <div className="client-file-body file-preview-image">
                  <img
                    src={file.url}
                    alt={file.name}
                    onError={() => {
                      if (file.id !== localId.current) return;
                      cancelPreview();
                      setFile(null);
                      setError(t('localReadFailed'));
                    }}
                  />
                </div>
              ) : file.blob?.type.startsWith('image/') ? (
                <FileImage blob={file.blob} name={file.name} />
              ) : file.extension === 'xlsx' ? (
                <XlsxPreview key={file.id} blob={file.blob!} />
              ) : file.extension === 'pptx' ? (
                <PptxPreview key={file.id} blob={file.blob!} />
              ) : file.extension === 'pdf' ? (
                file.chunkedSize ? (
                  <PdfPreview key={file.id} local={{ id: file.id, size: file.chunkedSize }} />
                ) : (
                  <PdfPreview key={file.id} blob={file.blob!} />
                )
              ) : file.segments ? (
                <div className="client-file-body">
                  {file.segments.map((s, i) => (
                    <section key={i}>
                      {s.label && <h3>{s.label}</h3>}
                      <Markdown content={s.text} intelligentUI={false} />
                    </section>
                  ))}
                </div>
              ) : (
                <LocalFileDirectory.Provider value={file.path?.replace(/[^\\/]+$/, '')}>
                  <LocalFileAction.Provider value={file.path ? openChild : openLocal}>
                    {textSize ? (
                      <PagedTextFile
                        key={file.id}
                        id={file.id}
                        size={textSize}
                        encoding={file.encoding}
                        blob={file.blob}
                        extension={file.extension}
                        fileLinks={file.links}
                        source={source}
                      />
                    ) : (
                      <div className="client-file-body">
                        <TextFile
                          fileLinks={file.links}
                          source={source}
                          extension={file.extension}
                          text={file.text || ''}
                        />
                      </div>
                    )}
                  </LocalFileAction.Provider>
                </LocalFileDirectory.Provider>
              ))}
          </FilePreviewPanel>
        )}
      </DrawerPresence>
    </LocalFileAction.Provider>
  );
}
