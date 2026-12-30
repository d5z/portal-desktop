import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { feedbackImageLimit } from '../../../shared/home/feedback';
import type { DesktopAPI } from '../../../shared/types';
import { Dialog } from '../../shared/components/dialog';
import { ImageViewer } from '../../shared/components/image-viewer';
import { Icon } from '../../shared/icons/icon';
import { t as common } from '../../shared/locales/common';
import { t } from '../../locales/feedback';
import {
  FeedbackConflict,
  FeedbackSubmission,
  feedbackInputError,
  isFeedbackImage,
  type FeedbackEntry,
  type FeedbackInput,
  type FeedbackProgress,
} from '../services/feedback';
import styles from './feedback-dialog.module.scss';

function ImagePreview({ file, screenshot = false }: { file: File; screenshot?: boolean }) {
  const [url, setUrl] = useState('');
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  const name = screenshot ? t('screenshot') : file.name;
  return (
    <>
      <button
        type="button"
        className={screenshot ? styles.shot : styles.thumbnail}
        aria-label={t('preview', { name })}
        onClick={() => setExpanded(true)}
      >
        {url && <img alt={name} src={url} />}
        {screenshot && <Icon name="lucide-maximize-2" />}
      </button>
      {expanded && (
        <ImageViewer src={url} name={name} actions={null} onClose={() => setExpanded(false)} />
      )}
    </>
  );
}

function AdditionalImages({
  images,
  inline,
  busy,
  onChange,
}: {
  images: File[];
  inline: boolean;
  busy: boolean;
  onChange(images: File[]): void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [notice, setNotice] = useState<'invalidFile' | 'imageLimit'>();
  const full = images.length >= feedbackImageLimit;
  const count = (
    <span className={styles.count} aria-live="polite">
      {images.length}/{feedbackImageLimit}
    </span>
  );
  return (
    <>
      <div className={styles.attach}>
        {!inline && (
          <strong>
            {t('additionalImages')} {count}
          </strong>
        )}
        <input
          hidden
          ref={picker}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          multiple
          disabled={busy || full}
          onChange={(event) => {
            const files = [...images];
            let warning: 'invalidFile' | 'imageLimit' | undefined;
            for (const file of Array.from(event.target.files ?? [])) {
              if (!isFeedbackImage(file)) {
                warning = 'invalidFile';
                continue;
              }
              if (
                files.some(
                  (f) =>
                    f.name === file.name &&
                    f.size === file.size &&
                    f.lastModified === file.lastModified,
                )
              )
                continue;
              if (files.length === feedbackImageLimit) {
                warning = 'imageLimit';
                break;
              }
              files.push(file);
            }
            event.target.value = '';
            setNotice(warning);
            onChange(files);
          }}
        />
        <button type="button" disabled={busy || full} onClick={() => picker.current?.click()}>
          <Icon name="chat-image" />
          {t('images')}
          {inline && count}
        </button>
      </div>
      {notice && (
        <p role="status" className={styles.hint}>
          {t(notice)}
        </p>
      )}
      {images.length > 0 && (
        <div className={styles.thumbnails}>
          {images.map((file) => (
            <div
              className={styles.file}
              title={file.name}
              key={JSON.stringify([file.name, file.size, file.lastModified])}
            >
              <ImagePreview file={file} />
              <button
                className={styles.remove}
                type="button"
                disabled={busy}
                aria-label={t('remove', { name: file.name })}
                onClick={() => {
                  setNotice(undefined);
                  onChange(images.filter((f) => file !== f));
                }}
              >
                <Icon name="chat-close" />
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export function FeedbackForm({
  api,
  context,
  entry,
  cardKey,
  onClose,
  signIn,
}: {
  api: DesktopAPI;
  context?: string;
  entry: FeedbackEntry;
  cardKey?: string;
  onClose(): void;
  signIn(): void;
}) {
  const [submission] = useState(() => new FeedbackSubmission(api, context ?? ''));
  // Only undefined is untouched. An empty string may be a deliberate edit.
  const [email = '', setEmail] = useState<string>();
  useEffect(() => {
    if (!context) return;
    const lookup = new AbortController();
    void submission.verifiedEmail(lookup.signal).then(
      (address) => {
        if (address && !lookup.signal.aborted) setEmail((current) => current ?? address);
      },
      () => {
        // A failed lookup leaves the contact field available for manual entry.
      },
    );
    return () => {
      lookup.abort();
      submission.cancel();
    };
  }, [context, submission]);
  const [emailTouched, setEmailTouched] = useState(false);
  const inline = entry.kind === 'draft';
  const suggestion = inline ? entry.text : undefined;
  const [description, setDescription] = useState(() =>
    entry.kind === 'message'
      ? t('quote', { message: entry.text.slice(0, 2000) })
      : (suggestion ?? ''),
  );
  const [images, setImages] = useState<File[]>([]);
  const descriptionInput = useRef<HTMLTextAreaElement>(null);
  const [screenshot, setScreenshot] = useState<File>();
  const [capturing, setCapturing] = useState<'initial' | 'retake' | undefined>(
    context ? 'initial' : undefined,
  );
  const [captureFailed, setCaptureFailed] = useState(false);
  useEffect(() => {
    if (!capturing) return;
    let disposed = false;
    // Let Chromium paint the client without the feedback form and opening menu.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(async () => {
        const png = await api.captureFeedbackWindow?.().catch(() => null);
        if (disposed) return;
        if (png) setScreenshot(new File([png], 'being-window.png', { type: 'image/png' }));
        setCaptureFailed(!png);
        setCapturing(undefined);
      });
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
    };
  }, [api, capturing]);
  useLayoutEffect(() => {
    if (!inline && !capturing) descriptionInput.current?.focus({ preventScroll: true });
  }, [capturing, inline]);
  const [includeLog, setLog] = useState(false);
  const [category, setCategory] = useState<string>(inline ? (entry.category ?? '') : '');
  const [pending, setPending] = useState<FeedbackProgress>();
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [separate, setSeparate] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const input: FeedbackInput = {
    email: email.trim(),
    description: description.trim(),
    category,
    source: entry.kind === 'client' ? 'client_entry' : 'conversation',
    screenshot,
    images,
    includeLog,
  };
  const invalid = feedbackInputError(input);
  const syncing = inline && !cardKey;
  const busy = !!capturing || !!pending;
  const hint =
    error ||
    (invalid && (invalid !== 'invalid' || (emailTouched && description.trim())) ? t(invalid) : '');
  const footerClass = inline ? styles.inlineFooter : 'dialog-footer';
  const content = (
    <>
      {!inline && (
        <div className={`dialog-heading ${styles.heading}`}>
          <div>
            <h2 id="feedback-title">
              {submitted
                ? t('success')
                : entry.kind === 'message'
                  ? t('conversation')
                  : common('feedback')}
            </h2>
            {context && !submitted && <p>{t('privacy')}</p>}
          </div>
          <button
            type="button"
            className="close"
            aria-label={common('close')}
            disabled={busy}
            onClick={onClose}
          />
        </div>
      )}
      {!context ? (
        <>
          <div className={inline ? undefined : 'dialog-body'}>{t('signIn')}</div>
          <div className={footerClass}>
            <button onClick={onClose}>{common('cancel')}</button>
            <button className="primary" onClick={signIn}>
              {t('login')}
            </button>
          </div>
        </>
      ) : submitted ? (
        <div className={footerClass}>
          <button className="primary" onClick={onClose}>
            {common('done')}
          </button>
        </div>
      ) : (
        <form
          className={inline ? undefined : 'dialog-form'}
          onChange={() => setError('')}
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy || syncing) return;
            if (invalid) {
              setError(t(invalid));
              return;
            }
            setError('');
            setPending('sending');
            try {
              if (separate) {
                submission.startSeparateTicket();
                setSeparate(false);
                setConflict(false);
              }
              await submission.submit(input, setPending, cardKey);
              if (inline) onClose();
              else setSubmitted(true);
            } catch (e) {
              if (e instanceof FeedbackConflict) setConflict(true);
              else setError(e instanceof Error ? e.message : t('failed'));
            } finally {
              setPending(undefined);
            }
          }}
        >
          <div className={inline ? styles.body : `dialog-body ${styles.body}`}>
            {!inline && <label htmlFor="feedback-description">{t('description')}</label>}
            <textarea
              id="feedback-description"
              aria-label={inline ? t('description') : undefined}
              aria-description={inline ? (suggestion ? t('drafted') : t('manual')) : undefined}
              ref={descriptionInput}
              required
              maxLength={65535}
              rows={4}
              value={description}
              readOnly={busy}
              placeholder={t('describe')}
              onChange={(e) => setDescription(e.target.value)}
            />
            <div className={inline ? styles.media : undefined}>
              {inline && screenshot && <ImagePreview file={screenshot} screenshot />}
              <div className={styles.attach}>
                {!inline && <strong>{t('screenshot')}</strong>}
                <div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setError('');
                      setCapturing('retake');
                    }}
                  >
                    <Icon name={screenshot ? 'lucide-refresh-cw' : 'chat-screen'} />
                    {screenshot ? t('retake') : t('capture')}
                  </button>
                  {screenshot && (
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={t('removeShot')}
                      title={t('removeShot')}
                      onClick={() => {
                        setError('');
                        setCaptureFailed(false);
                        setScreenshot(undefined);
                      }}
                    >
                      <Icon name="lucide-trash" />
                      {!inline && t('removeShot')}
                    </button>
                  )}
                </div>
              </div>
              {captureFailed && (
                <p className={styles.hint} role="status">
                  {t('captureFailed')}
                </p>
              )}

              {!inline && screenshot && <ImagePreview file={screenshot} screenshot />}
              <AdditionalImages
                inline={inline}
                images={images}
                busy={busy}
                onChange={(next) => {
                  setImages(next);
                  setError('');
                }}
              />
              {suggestion && description !== suggestion && (
                <button
                  className={styles.useDraft}
                  type="button"
                  disabled={busy}
                  onClick={() => setDescription(suggestion)}
                >
                  {t('useDraft')}
                </button>
              )}
            </div>
            {inline && <div className={styles.hint}>{t('privacy')}</div>}
            <div className={styles.fields}>
              <div className="field-row">
                <label htmlFor="feedback-email">{t('email')}</label>
                <input
                  id="feedback-email"
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                  required
                  placeholder={t('emailHint')}
                  value={email}
                  readOnly={busy}
                  onBlur={() => setEmailTouched(true)}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              <div className="field-row">
                <label htmlFor="feedback-category">{t('category')}</label>
                <select
                  id="feedback-category"
                  value={category}
                  disabled={busy}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  <option value="">{t('categoryHint')}</option>
                  <option value="bug">{t('bug')}</option>
                  <option value="feature_request">{t('feature')}</option>
                  <option value="other">{t('other')}</option>
                </select>
              </div>
            </div>
          </div>
          <div className={`${footerClass} ${styles.footer}`}>
            {conflict && (
              <div className="form-error" role="alert">
                {t('conflict')}
                <label>
                  <input
                    type="checkbox"
                    checked={separate}
                    disabled={busy}
                    onChange={(event) => setSeparate(event.target.checked)}
                  />
                  {t('separate')}
                </label>
              </div>
            )}
            {hint && (
              <div className="form-error" role="alert">
                {hint}
              </div>
            )}
            {typeof pending === 'object' || pending === 'collecting' ? (
              <>
                <span role="status">
                  {pending === 'collecting' ? t('collecting') : t('uploading', pending)}
                </span>
                <button
                  key="cancel-upload"
                  type="button"
                  className="secondary"
                  onClick={() => submission.cancel()}
                >
                  {t('cancelUpload')}
                </button>
              </>
            ) : (
              <>
                <div className={styles.log}>
                  <label>
                    <input
                      type="checkbox"
                      aria-describedby={includeLog ? 'feedback-log-hint' : undefined}
                      checked={includeLog}
                      disabled={busy}
                      onChange={(e) => setLog(e.target.checked)}
                    />
                    {t('log')}
                  </label>
                  {includeLog && (
                    <p id="feedback-log-hint" className={styles.hint}>
                      {t('logHint')}
                    </p>
                  )}
                </div>
                <div className={styles.actions}>
                  <button type="button" className="secondary" disabled={busy} onClick={onClose}>
                    {common('cancel')}
                  </button>
                  <button type="submit" disabled={busy || syncing || !!invalid} className="primary">
                    {pending ? t('sending') : syncing ? t('syncing') : t('submit')}
                  </button>
                </div>
              </>
            )}
          </div>
        </form>
      )}
    </>
  );
  if (inline)
    return (
      <section
        className={styles.inline}
        data-capturing={capturing}
        data-chat-feedback=""
        aria-label={common('feedback')}
        aria-busy={busy}
        onPaste={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
            event.preventDefault();
          if (
            event.key === 'Escape' &&
            !event.nativeEvent.isComposing &&
            !busy &&
            !document.querySelector('dialog[open]')
          ) {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        {content}
      </section>
    );
  return (
    <Dialog
      open
      onClose={onClose}
      busy={busy}
      dismissOnBackdrop={false}
      className={styles.dialog}
      data-capturing={capturing || undefined}
      data-ui-dialog-motion={capturing ? 'none' : undefined}
      aria-labelledby="feedback-title"
    >
      {content}
    </Dialog>
  );
}
