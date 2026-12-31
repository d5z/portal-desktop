import { t } from '../locales/common';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { LocalFileAction, LocalFileDirectory, type SnapshotForSource } from './local-file-context';
import { ConfirmationDialog } from './confirmation-dialog';
import { FileCard, type FileCardMenu } from './file-card';
import { resolveLocalFilePath } from '../../../shared/files/local';
import { checkLocalFile, localFileChanges } from '../services/local-file-availability';
import {
  localFileUnavailableMessage,
  readLocalFileAvailability,
  type LocalFileAvailability,
} from '../services/local-file-check';
import { localPreviewReference, postFilePreview } from '../services/file-preview-bridge';

export { LocalFileAction, LocalFilePreviewOpen, LocalFileDirectory } from './local-file-context';

export function LocalFileLink({
  path: reference,
  snapshotPath,
  snapshotUrl,
  snapshotForSource,
  children,
  card = false,
  listCard,
  inlineCode = false,
  showIndicator = true,
  indicator = showIndicator ? ' ↗' : undefined,
  unavailable,
}: {
  path: string;
  snapshotPath?: string;
  snapshotUrl?: string;
  snapshotForSource?: SnapshotForSource;
  children?: ReactNode;
  card?: boolean | 'inferred';
  listCard?: {
    name: string;
    title?: string;
    menu?: (open: (action?: (path: string) => void) => void) => FileCardMenu;
  };
  inlineCode?: boolean;
  showIndicator?: boolean;
  indicator?: ReactNode;
  unavailable?: (reason: string) => ReactNode;
}) {
  const preview = useContext(LocalFileAction);
  const directory = useContext(LocalFileDirectory);
  const path = resolveLocalFilePath(reference, directory);
  const [availability, setAvailability] = useState<{ path: string; ready: LocalFileAvailability }>({
    path: '',
    ready: null,
  });
  const [check, setCheck] = useState(0);
  const version = useRef(0);
  const opening = useRef<{ path: string } | null>(null);
  useEffect(() => {
    if (!preview) return;
    const verify = () => {
      // A passive focus/ready check must not invalidate an explicit pending click.
      if (opening.current?.path === path) return;
      const ticket = ++version.current;
      void checkLocalFile(path).then((ready) => {
        if (ticket === version.current) setAvailability({ path, ready });
      });
    };
    const update = (ready: LocalFileAvailability) => {
      version.current++;
      setAvailability({ path, ready });
    };
    const onChange = (event: Event) => update((event as CustomEvent<LocalFileAvailability>).detail);
    const invalidate = (event: MessageEvent) => {
      if (
        event.source === window.parent &&
        event.data?.type === 'beings:local-files-ready' &&
        event.data.revision === new URLSearchParams(location.search).get('revision')
      ) {
        verify();
        return;
      }
      if (
        event.source !== window.parent ||
        event.data?.type !== 'beings:local-file-unavailable' ||
        event.data.path !== path ||
        event.data.revision !== new URLSearchParams(location.search).get('revision')
      )
        return;
      update(readLocalFileAvailability(event.data.availability));
    };
    verify();
    window.addEventListener('focus', verify);
    if (window.parent === window) localFileChanges.addEventListener(path, onChange);
    else window.addEventListener('message', invalidate);
    return () => {
      version.current += 1;
      window.removeEventListener('focus', verify);
      localFileChanges.removeEventListener(path, onChange);
      window.removeEventListener('message', invalidate);
    };
  }, [path, preview, check]);
  const name = path.split(/[\\/]/).pop() || path;
  const reason =
    (!inlineCode || snapshotPath) &&
    preview &&
    availability.path === path &&
    availability.ready !== null &&
    availability.ready !== true
      ? localFileUnavailableMessage(availability.ready)
      : '';
  const [fallback, setFallback] = useState<{
    source: string;
    snapshot: string;
    action: (path: string) => void;
  }>();
  const open = async (action = preview) => {
    if (!action) return;
    if (opening.current?.path === path) return;
    const operation = { path };
    opening.current = operation;
    const ticket = ++version.current;
    try {
      const ready = await checkLocalFile(path, true);
      if (ticket !== version.current) return;
      setAvailability({ path, ready });
      if (ready === 'missing' && snapshotPath && snapshotPath !== path)
        setFallback({ source: path, snapshot: snapshotPath, action });
      else if (action !== preview) action(path);
      else if (snapshotPath) preview(path, snapshotUrl);
      else if (snapshotForSource) preview(path, undefined, snapshotForSource);
      else preview(snapshotUrl || path);
    } finally {
      if (opening.current === operation) opening.current = null;
    }
  };
  const confirmSnapshot = fallback &&
    fallback.source === path &&
    fallback.snapshot === snapshotPath && (
      <ConfirmationDialog
        prompt={{
          title: t('originalMissing'),
          message: t('snapshotHint'),
          detail: path,
          buttons: [t('cancel'), t('openSnapshot')],
        }}
        onAnswer={({ response }) => {
          setFallback(undefined);
          if (response === 1)
            fallback.action(
              fallback.action === preview && snapshotUrl ? snapshotUrl : fallback.snapshot,
            );
        }}
      />
    );
  if (listCard)
    return (
      <>
        {confirmSnapshot}
        <FileCard
          path={path}
          name={listCard.name}
          localPath={path}
          layout="list"
          menu={listCard.menu?.(open)}
          title={reason || (listCard.title ?? t('previewInClientPath', { path }))}
          disabled={!preview}
          openLabel={reason ? t('viewFileIssueName', { name: listCard.name }) : undefined}
          onOpen={() => void open()}
        />
      </>
    );
  const ready = availability.path === path && availability.ready === true;
  // Keep ambiguous source text until the host or a Work delivery confirms the file.
  if (card === 'inferred' && !ready) return children;
  const canCopy =
    availability.path === path &&
    (ready ||
      availability.ready === 'unsupported' ||
      availability.ready === 'too-large' ||
      (availability.ready !== null && typeof availability.ready === 'object'));
  const showIssue = () =>
    snapshotPath ? void open() : preview?.(path, undefined, snapshotForSource);
  // Virtual rows remount while scrolling. A filename alone would collapse the card on every check.
  if (card && preview)
    return (
      <>
        {confirmSnapshot}
        <FileCard
          path={path}
          name={name}
          localPath={ready ? path : null}
          copyPath={canCopy ? path : undefined}
          className="chat-local-file-card"
          disabled={!ready && !reason}
          title={reason || t('previewInClientPath', { path })}
          openLabel={reason ? t('viewFileIssueName', { name }) : undefined}
          onPointerEnter={
            !ready && !snapshotPath ? () => setCheck((value) => value + 1) : undefined
          }
          onOpen={reason ? showIssue : () => void open()}
        />
      </>
    );
  if (!preview || !ready) {
    const value = inlineCode ? children : card ? name : children;
    if (reason)
      return (
        <>
          {confirmSnapshot}
          <button
            type="button"
            onPointerEnter={snapshotPath ? undefined : () => setCheck((value) => value + 1)}
            className="chat-local-file-link"
            data-local-file={unavailable ? path : undefined}
            title={reason}
            aria-label={t('viewFileIssueName', { name })}
            onClick={showIssue}
          >
            {value}
            {unavailable?.(reason)}
          </button>
        </>
      );
    return <span onPointerEnter={() => setCheck((value) => value + 1)}>{value}</span>;
  }
  return (
    <button
      type="button"
      className="chat-local-file-link"
      data-local-file={path}
      title={t('previewInClientPath', { path })}
      onClick={() => void open()}
    >
      {children}
      {indicator && <span aria-hidden="true">{indicator}</span>}
    </button>
  );
}

export function requestLocalFilePreview(path: string, snapshotUrl?: string) {
  const reference = localPreviewReference(path, snapshotUrl);
  if (reference)
    postFilePreview({ type: 'beings:local-file-preview', path: reference, snapshotUrl });
}
