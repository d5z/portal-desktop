import { t } from '../../../shared/locales/attachments';
import { RemoteImage } from '../../../shared/components/remote-image';

export function AttachmentImageUpload({
  src,
  name,
  blob,
  status,
  percent,
  open,
  onError,
}: {
  src: string;
  name: string;
  blob?: Blob;
  status?: string;
  percent?: number;
  open?: () => void;
  onError?: () => void;
}) {
  return (
    <section className="attachment-image-card attachment-image-upload" aria-label={name}>
      {src ? (
        open ? (
          <button
            type="button"
            data-slot="image-thumbnail"
            aria-label={t('previewName', { name })}
            onClick={open}
          >
            <img src={src} alt={name} onError={onError} />
          </button>
        ) : (
          <RemoteImage src={src} name={name} blob={blob} onError={onError} />
        )
      ) : (
        <div
          className="attachment-image-placeholder attachment-image-skeleton"
          role="status"
          aria-label={t('loadingImageName', { name })}
          aria-busy="true"
        />
      )}
      {status && (
        <div className="attachment-image-upload-status">
          <span role="status">{status}</span>
          {percent !== undefined && (
            <progress aria-label={t('uploadProgressForName', { name })} max={100} value={percent} />
          )}
        </div>
      )}
    </section>
  );
}
