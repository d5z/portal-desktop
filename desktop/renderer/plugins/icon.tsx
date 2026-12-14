import { t } from '../locales/plugins';
import { t as commonText } from '../shared/locales/common';
import { Icon } from '../shared/icons/icon';
import { useId, useState } from 'react';
import {
  MAX_PLUGIN_ICON_BYTES,
  PLUGIN_ICON_TYPES,
  isPluginIconText,
  parsePluginIcon,
} from '../../shared/plugins/icon';
import { Dialog } from '../shared/components/dialog';
import { errorText } from '../shared/models/store';
import type { PluginsModel } from './model';
import clsx from 'clsx';
import styles from './icon.module.scss';

export function PluginIcon({ icon }: { icon?: string }) {
  const [failed, setFailed] = useState<string>();
  if (icon?.startsWith('data:image/') && failed !== icon) {
    return (
      <img
        className={styles.icon}
        src={icon}
        alt=""
        aria-hidden="true"
        draggable={false}
        onError={() => setFailed(icon)}
      />
    );
  }
  if (icon && isPluginIconText(icon))
    return (
      <span className={clsx(styles.icon, styles.text)} aria-hidden="true">
        {icon}
      </span>
    );
  return (
    <Icon
      name="plugin-navigation"
      className={styles.icon}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

export function PluginIconEditor({
  model,
  id,
  view,
  title,
  overridden,
}: {
  model: PluginsModel;
  id: string;
  view: string;
  title: string;
  overridden: boolean;
}) {
  const dialogId = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const icon = model.icon(id, view);
  const save = async (value: string | null) => {
    setError('');
    try {
      if (value !== null) parsePluginIcon(value, false);
      await model.setIcon(id, view, value);
      if (!model.error) setOpen(false);
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <>
      <button
        className={clsx('secondary', styles.edit)}
        aria-label={t('navigationIcon', { title })}
        title={t('customNavigationIcon')}
        disabled={model.busy || !model.api?.setIcon}
        onClick={() => {
          setDraft(icon || '');
          setError('');
          setOpen(true);
        }}
      >
        <PluginIcon icon={icon} />
        <span>{t('icon')}</span>
      </button>
      <Dialog
        id={dialogId}
        className={styles.dialog}
        open={open}
        busy={reading || model.busy}
        onClose={() => setOpen(false)}
        aria-label={t('navigationIcon', { title })}
      >
        <h2>{t('iconHeading', { title })}</h2>
        <div className={styles.preview} data-slot="plugin-icon-preview">
          <PluginIcon icon={draft || undefined} />
        </div>
        <label>
          {t('emojiOrShortText')}
          <input
            aria-label={t('emojiOrShortText')}
            value={draft.startsWith('data:') ? '' : draft}
            placeholder={t('example')}
            disabled={model.busy || reading}
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
        <label className={styles.file}>
          {t('uploadImage')}
          <input
            type="file"
            aria-label={t('uploadIconImage')}
            accept=".png,.jpg,.jpeg,.webp,.svg"
            disabled={model.busy || reading}
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              setError('');
              setReading(true);
              try {
                const type = PLUGIN_ICON_TYPES[file.name.split('.').pop()!.toLowerCase()];
                if (!type || !file.size || file.size > MAX_PLUGIN_ICON_BYTES)
                  throw new Error(t('invalidIconFile'));
                const data = await new Promise<string>((resolve, reject) => {
                  const reader = new FileReader();
                  reader.onload = () => resolve(String(reader.result));
                  reader.onerror = () => reject(new Error(t('imageReadFailed')));
                  reader.readAsDataURL(file);
                });
                const icon = parsePluginIcon(`data:${type};base64,${data.split(',')[1]}`, false);
                const preview = new Image();
                preview.src = icon;
                try {
                  await preview.decode();
                } catch {
                  throw new Error(t('imageDecodeFailed'));
                }
                setDraft(icon);
              } catch (e) {
                setError(errorText(e));
              } finally {
                setReading(false);
              }
            }}
          />
        </label>
        <p className="field-help">{t('iconRequirements')}</p>
        {(error || model.error) && <p role="alert">{error || model.error}</p>}
        <div className={styles.actions}>
          <button
            className="secondary"
            disabled={model.busy || reading || !overridden}
            onClick={() => void save(null)}
          >
            {t('restoreDefaults')}
          </button>
          <button
            className="secondary"
            disabled={model.busy || reading}
            onClick={() => setOpen(false)}
          >
            {commonText('cancel')}
          </button>
          <button
            className="primary"
            disabled={model.busy || reading || !draft}
            onClick={() => void save(draft)}
          >
            {commonText('save')}
          </button>
        </div>
      </Dialog>
    </>
  );
}
