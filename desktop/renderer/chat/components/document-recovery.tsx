import styles from './document-recovery.module.scss';
import { useEffect, useRef, useState, type ReactNode, type ReactElement } from 'react';
import { t } from '../../locales/chat';
import { FileName } from '../../shared/components/file-name';
import { attachmentRequestSignal } from '../../../shared/files/attachments';
import { attachmentFetch } from '../../shared/services/attachment-transport';
import type { AttachmentPreviews, HistoryCache } from '../history/history-cache';
import {
  syncDocument,
  type DocumentSync,
  type DocumentSyncStage,
} from '../attachments/services/document-sync';

type Failure = { stage: DocumentSyncStage | 'save'; unsaved?: DocumentSync };

export function DocumentRecovery({
  names,
  sync,
  scene,
  reference,
  endpoint,
  cache,
  previews,
  delivery,
  children,
}: {
  children?: (rows: ReactElement[]) => ReactNode;
  names: string[];
  sync?: DocumentSync;
  scene: string;
  reference: string;
  endpoint: string;
  cache?: HistoryCache;
  previews?: AttachmentPreviews;
  delivery?: 'unknown' | 'failed';
}) {
  const [updated, setUpdated] = useState<DocumentSync>();
  const cached = cache?.peekPreviews(scene, reference);
  const saved = cached?.documentSync;
  const current = saved && (!sync || saved.key === sync.key) ? saved : (updated ?? sync);
  const [busy, setBusy] = useState<number>();
  const [failures, setFailures] = useState<Record<number, Failure>>({});
  const active = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => active.current?.abort(), []);
  async function recover(index: number, original?: File) {
    if (!current || active.current || !scene || !endpoint) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(index);
    let stage: Failure['stage'] = 'original';
    let unsaved: DocumentSync | undefined;
    async function save(next: DocumentSync) {
      controller.signal.throwIfAborted();
      stage = 'save';
      unsaved = next;
      if (
        cache &&
        !(await cache.savePreviews(scene, reference, {
          images: cached?.images ?? previews?.images ?? [],
          localNames: names,
          documentSync: next,
        }))
      )
        throw new Error('Cannot save attachment status');
      controller.signal.throwIfAborted();
      unsaved = undefined;
      setUpdated(next);
    }
    try {
      // A failed cache write can be retried without uploading or creating another record.
      const resume = failures[index]?.unsaved;
      if (resume) {
        await save(resume);
        if (resume.files[index].syncedId) return;
      }
      const next = await syncDocument(
        (path, init) => {
          const headers = new Headers(init?.headers);
          headers.set('X-Portal-Scene-Id', scene);
          return attachmentFetch(endpoint, path, {
            ...init,
            headers,
            signal: attachmentRequestSignal(path, init?.method ?? 'GET', controller.signal),
          });
        },
        scene,
        resume ?? current,
        index,
        original,
        save,
        (value) => {
          stage = value;
        },
      );
      await save(next);
    } catch {
      if (!controller.signal.aborted)
        setFailures((previous) => ({ ...previous, [index]: { stage, unsaved } }));
    } finally {
      active.current = undefined;
      setBusy(undefined);
    }
  }
  function status(index: number) {
    if (busy === index) return t('documentChecking');
    const file = current?.files[index];
    if (!file) return t('documentUnconfirmed');
    if (file.syncedId) {
      const summaryOnly = current?.summaryOnly ?? sync?.summaryOnly;
      if (delivery === 'unknown')
        return t(summaryOnly ? 'documentStoredMessageUnknown' : 'documentStoredTextUnknown');
      if (delivery === 'failed')
        return t(summaryOnly ? 'documentStoredMessageFailed' : 'documentStoredTextFailed');
      return t('documentStored');
    }
    switch (failures[index]?.stage) {
      case 'original':
        return t('documentMismatch');
      case 'read':
        return t('documentReadFailed');
      case 'upload':
        return t('documentUploadFailed');
      case 'verify':
        return t('documentVerifyFailed');
      case 'create':
        return t('documentCreateFailed');
      case 'save':
        return t('documentSaveFailed');
    }
    if (file.attachmentId || file.uploadedId) return t('documentRecordUnconfirmed');
    if (file.uploadStage === 'preparing') return t('documentPrepareFailed');
    if (file.uploadStage === 'uploading') return t('documentTransferFailed');
    if (file.uploadStage === 'confirming') return t('documentConfirmFailed');
    return t('documentLocal');
  }
  // Gateway documents leave holes in names. Recovery metadata contains only local files.
  let localIndex = 0;
  const rows = names.map((name) => {
    const index = localIndex++;
    const file = current?.files[index];
    const verify = file?.attachmentId || file?.uploadedId || failures[index]?.unsaved;
    return (
      <div className={styles.row} key={file?.uploadKey ?? index}>
        <FileName name={name} />
        <small role="status">{status(index)}</small>
        {file && (verify || file.recoveryHash) && !file.syncedId && endpoint && scene && (
          <button
            type="button"
            title={name}
            disabled={busy !== undefined}
            onClick={({ currentTarget }) => {
              if (verify) void recover(index);
              else {
                const picker = document.createElement('input');
                picker.type = 'file';
                picker.onchange = () => {
                  const selected = picker.files?.[0];
                  if (selected && currentTarget.isConnected) void recover(index, selected);
                };
                picker.click();
              }
            }}
          >
            {verify ? t('documentVerify') : t('documentUpload')}
          </button>
        )}
      </div>
    );
  });
  return children ? children(rows) : <div className="attachment-file-label">{rows}</div>;
}
