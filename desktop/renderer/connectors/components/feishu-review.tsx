import { useState } from 'react';
import {
  personalDownloadLimit,
  personalFileExtensions,
  personalUploadLimit,
} from '../../../shared/home/feishu-cli';
import { t } from '../../locales/home';
import { Dialog } from '../../shared/components/dialog';
import dialog from '../../shared/components/confirmation-dialog.module.scss';
import { t as common } from '../../shared/locales/common';
import { describePersonal, type ReviewCard } from '../services/feishu-chat';
import styles from './feishu-personal.module.scss';

const accept = personalFileExtensions.map((ext) => '.' + ext).join(',');
const extension = (file: File) => file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();

async function readFile(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192)
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { extension: extension(file), content: btoa(raw) };
}

function download(result: unknown) {
  const { extension, content } = result as { extension: string; content: string };
  if (
    typeof content !== 'string' ||
    !content ||
    content.length > Math.ceil(personalDownloadLimit / 3) * 4
  )
    throw new Error();
  const bytes = Uint8Array.from(atob(content), (s) => s.charCodeAt(0));
  if (!bytes.length || bytes.length > personalDownloadLimit) throw new Error();
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.download = 'feishu.' + (personalFileExtensions.includes(extension) ? extension : 'bin');
  link.href = url;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function FeishuReview({ card, close }: { card: ReviewCard; close(): void }) {
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const op = card.args;
  const fields = op ? [...Object.entries(op.params ?? {}), ...Object.entries(op.data ?? {})] : [];
  const title = t(op ? 'fcReview' : 'fcSave');
  const invalid =
    file &&
    (!file.size ||
      file.size > personalUploadLimit ||
      !file.name.includes('.') ||
      !personalFileExtensions.includes(extension(file)));
  async function decide(approve: boolean) {
    if (busy || card.signal.aborted) return;
    if (!approve && (!op || failed)) return close();
    setBusy(true);
    try {
      const upload = approve && file ? await readFile(file) : undefined;
      if (card.signal.aborted) return;
      const result = await card.respond(approve, upload);
      if (card.signal.aborted) return;
      if (!op) download(result);
      close();
    } catch {
      setBusy(false);
      setFailed(true);
    }
  }
  return (
    <Dialog
      open
      busy={busy}
      dismissOnBackdrop={false}
      onClose={() => void decide(false)}
      className={dialog.dialog + ' ' + styles.review}
      aria-label={title}
    >
      <h2>{title}</h2>
      <p>
        <bdi>{card.account}</bdi> · {t('fcCloud')}
      </p>
      {op && (
        <>
          <p className={dialog.detail}>{t('fcReviewHint')}</p>
          {fields.length > 0 && (
            <details open>
              <summary>{t('fcDetails')}</summary>
              <p>{describePersonal(op)}</p>
              <dl dir="ltr">
                {fields.map(([key, value]) => (
                  <div key={key}>
                    <dt>{key}</dt>
                    <dd>
                      {(typeof value === 'string' ? value : JSON.stringify(value)).replace(
                        /[\u202a-\u202e\u2066-\u2069]/g,
                        '�',
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </details>
          )}
          <label>
            {t('fcChooseUpload')}
            <input
              type="file"
              accept={accept}
              disabled={busy}
              aria-invalid={!!invalid}
              onChange={(event) => {
                setFile(event.target.files?.[0]);
                setFailed(false);
              }}
            />
          </label>
        </>
      )}
      {(invalid || failed) && (
        <p className="form-error" role="alert">
          {t(invalid ? 'fcInvalidUpload' : 'fcReviewFailed')}
        </p>
      )}
      <footer className={dialog.actions}>
        <button
          type="button"
          className={dialog.secondary}
          disabled={busy}
          onClick={() => void decide(false)}
        >
          {common('cancel')}
        </button>
        <button
          type="button"
          className={dialog.primary}
          disabled={busy || (!!op && (!file || invalid))}
          onClick={() => void decide(true)}
        >
          {t(op ? 'fcApproveOnce' : 'fcSave')}
        </button>
      </footer>
    </Dialog>
  );
}
