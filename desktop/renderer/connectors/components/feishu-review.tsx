import { useState } from 'react';
import { entry } from '../../../shared/home/feishu-cli-catalog';
import { t } from '../../locales/home';
import type { ReviewCard } from '../services/feishu-chat';
import buttons from './feishu.module.scss';
import styles from './feishu-personal.module.scss';

const safeSuffix = /^(csv|txt|md|docx|xlsx|pptx|pdf|jpg|jpeg|png|gif|webp)$/;
async function readFile(file: File) {
  const extension = file.name.split('.').at(-1)?.toLowerCase() || '';
  if (!safeSuffix.test(extension) || !file.size || file.size > 384 * 1024) throw new Error();
  const bytes = new Uint8Array(await file.arrayBuffer());
  let raw = '';
  for (let i = 0; i < bytes.length; i += 8192)
    raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { extension, content: btoa(raw) };
}
function download(result: unknown) {
  const { extension, content } = result as { extension: string; content: string };
  if (typeof content !== 'string' || !content || content.length > 5600000) throw new Error();
  const url = URL.createObjectURL(
    new Blob([Uint8Array.from(atob(content), (s) => s.charCodeAt(0))], {
      type: 'application/octet-stream',
    }),
  );
  const link = document.createElement('a');
  link.download = 'feishu.' + (safeSuffix.test(extension) ? extension : 'bin');
  link.href = url;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function FeishuReview({ card, close }: { card: ReviewCard; close(): void }) {
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const op = card.args;
  const item = op?.tool === 'cli' ? entry(op.command) : undefined;
  async function decide(approve: boolean) {
    if (busy || card.signal.aborted) return;
    setBusy(true);
    try {
      const fileData = approve && card.upload && file ? await readFile(file) : undefined;
      if (card.signal.aborted) return;
      const result = await card.respond(approve, fileData);
      if (!op && approve && !card.signal.aborted) download(result);
      close();
    } catch {
      setBusy(false);
      setFailed(true);
    }
  }
  return (
    <aside className={styles.review} role="dialog" aria-label={t(op ? 'fcReview' : 'fcSave')}>
      <strong>{op ? t('fcReview') : t('fcSave')}</strong>
      <div>
        {card.account} · {t(card.local ? 'fcLocal' : 'fcCloud')} · {card.id.slice(0, 8)}
      </div>
      {op && (
        <>
          <p>{item?.label}</p>
          <pre dir="ltr">
            {JSON.stringify(op, null, 2).replace(/[\u202a-\u202e\u2066-\u2069]/g, '�')}
          </pre>
          <small>{t('fcReviewHint')}</small>
        </>
      )}
      {card.upload && (
        <label>
          {t('fcChooseUpload')}
          <input
            type="file"
            accept=".csv,.txt,.md,.docx,.xlsx,.pptx,.pdf,.jpg,.jpeg,.png,.gif,.webp"
            onChange={(e) => setFile(e.target.files?.[0])}
          />
        </label>
      )}
      {failed && <div role="alert">{t('fcReviewFailed')}</div>}
      <div className={styles.line}>
        {op && (
          <button
            type="button"
            className={buttons.secondary}
            disabled={busy}
            onClick={() => void decide(false)}
          >
            {t('fcDecline')}
          </button>
        )}
        <button
          type="button"
          className={buttons.primary}
          disabled={busy || (card.upload && !file)}
          onClick={() => void decide(true)}
        >
          {t(op ? 'fcApproveOnce' : 'fcSave')}
        </button>
      </div>
    </aside>
  );
}
