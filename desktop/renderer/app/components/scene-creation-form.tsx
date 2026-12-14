import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { useId, useState } from 'react';
import { publicErrorMessage } from '../../../shared/errors';
import { Dialog } from '../../shared/components/dialog';
import styles from './scene-creation-form.module.scss';

export function SceneCreationForm({
  create,
  close,
}: {
  create: (name: string) => Promise<void>;
  close: () => void;
}) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  return (
    <Dialog
      open
      busy={busy}
      onClose={close}
      aria-labelledby={`${id}-title`}
      className={`utility-dialog ${styles.dialog}`}
    >
      <h2 id={`${id}-title`}>{t('newChat')}</h2>
      <form
        className="settings-field"
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy) return;
          const name = String(new FormData(event.currentTarget).get('name'));
          setBusy(true);
          setError('');
          try {
            await create(name);
            close();
          } catch (failure) {
            setError(publicErrorMessage(failure));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label htmlFor={id}>{t('chatName')}</label>
        <div className={`settings-item-control ${styles.controls}`}>
          <input
            id={id}
            name="name"
            required
            maxLength={128}
            autoFocus
            readOnly={busy}
            onChange={() => setError('')}
          />
          <button type="button" disabled={busy} onClick={close}>
            {commonText('cancel')}
          </button>
          <button type="submit" disabled={busy}>
            {busy ? t('creating') : t('newChat')}
          </button>
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
}
