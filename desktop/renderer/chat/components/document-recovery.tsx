import styles from './document-recovery.module.scss';
import { useEffect, useRef, useState, type ReactNode, type ReactElement } from 'react';
import { t } from '../../locales/chat';
import { FileName } from '../../shared/components/file-name';
import type { AttachmentPreviews, HistoryCache } from '../history/history-cache';
import { syncDocument, type DocumentSync } from '../attachments/services/document-sync';
import { viewRequest } from '../attachments/services/view';

export function DocumentRecovery({
  names,
  sync,
  scene,
  reference,
  endpoint,
  cache,
  previews,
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
}) {
  const [updated, setUpdated] = useState<DocumentSync>();
  const current = updated ?? sync;
  const [busy, setBusy] = useState<number>();
  const [failed, setFailed] = useState<number>();
  const active = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => active.current?.abort(), []);
  async function recover(index: number, original?: File) {
    if (!current || active.current || !scene || !endpoint) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(index);
    setFailed(undefined);
    try {
      const request = viewRequest(endpoint, controller.signal);
      const next = await syncDocument(
        (path, init) => {
          const headers = new Headers(init?.headers);
          headers.set('X-Portal-Scene-Id', scene);
          return request(path, { ...init, headers });
        },
        scene,
        current,
        index,
        original,
      );
      controller.signal.throwIfAborted();
      if (
        cache &&
        !(await cache.savePreviews(scene, reference, {
          ...previews,
          images: previews?.images ?? [],
          localNames: names,
          documentSync: next,
        }))
      )
        throw new Error('Cannot save attachment status');
      setUpdated(next);
    } catch {
      if (!controller.signal.aborted) setFailed(index);
    } finally {
      active.current = undefined;
      setBusy(undefined);
    }
  }
  // Gateway documents leave holes in names. Recovery metadata contains only local files.
  let localIndex = 0;
  const rows = names.map((name) => {
    const index = localIndex++;
    const file = current?.files[index];
    return (
      <div className={styles.row} key={file?.uploadKey ?? index}>
        <FileName name={name} />
        <small role="status">
          {busy === index
            ? t('documentChecking')
            : file?.syncedId
              ? t('documentStored')
              : failed === index
                ? t('documentRetryFailed')
                : file?.attachmentId || !file
                  ? t('documentUnconfirmed')
                  : t('documentLocal')}
        </small>
        {file &&
          (file.attachmentId || file.recoveryHash) &&
          !file.syncedId &&
          endpoint &&
          scene && (
            <button
              type="button"
              title={name}
              disabled={busy !== undefined}
              onClick={() => {
                if (file.attachmentId) void recover(index);
                else {
                  const picker = document.createElement('input');
                  picker.type = 'file';
                  picker.onchange = () => {
                    const selected = picker.files?.[0];
                    if (selected) void recover(index, selected);
                  };
                  picker.click();
                }
              }}
            >
              {file.attachmentId ? t('documentVerify') : t('documentUpload')}
            </button>
          )}
      </div>
    );
  });
  return children ? children(rows) : <div className="attachment-file-label">{rows}</div>;
}
