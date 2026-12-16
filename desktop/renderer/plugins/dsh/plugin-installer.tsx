import { useState } from 'react';
import { localeRuntime } from '../../../shared/i18n';
import { t } from '../../locales/plugins';
import { t as commonText } from '../../shared/locales/common';
import { createPortal } from 'react-dom';
import { Dialog } from '../../shared/components/dialog';

export function DshPluginInstaller({
  open,
  busy,
  error,
  canActivate,
  onClose,
  onInstall,
}: {
  open: boolean;
  busy: boolean;
  error: string;
  canActivate: boolean;
  onClose(): void;
  onInstall(source?: string): Promise<boolean>;
}) {
  const [source, setSource] = useState('');
  const install = async (value?: string) => {
    if (await onInstall(value)) setSource('');
  };
  return createPortal(
    <Dialog
      id="dsh-install-dialog"
      open={open}
      busy={busy}
      onClose={onClose}
      aria-labelledby="dsh-install-title"
    >
      <div className="dialog-heading">
        <h2 id="dsh-install-title">{t('installPlugin')}</h2>
        <button
          className="close"
          aria-label={t('closePluginInstaller')}
          disabled={busy}
          onClick={onClose}
        />
      </div>
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          void install(source.trim());
        }}
      >
        <div className="dialog-body">
          <p className="field-help">{t('installHelp')}</p>
          <label htmlFor="dsh-source">{t('pluginSource')}</label>
          <input
            id="dsh-source"
            autoFocus
            value={source}
            onChange={(event) => setSource(event.target.value)}
            placeholder={t('sourcePlaceholder')}
            disabled={busy}
          />
          <div className="dsh-install-alternatives">
            <button
              className="secondary"
              type="button"
              disabled={busy || !canActivate}
              onClick={() => void install()}
            >
              {t('chooseLocalPlugin')}
            </button>
            <a
              href={localeRuntime.resolveText({
                zh: 'https://dshopen.org/zh/',
                en: 'https://dshopen.org/',
              })}
              target="_blank"
              rel="noreferrer"
            >
              {t('browseCommunityPlugins')}
            </a>
          </div>
          <p className="field-help">{t('installConfirmation')}</p>
          {busy && (
            <p className="dsh-operation-status" role="status">
              {t('installingAndLoadingPlugin')}
            </p>
          )}
          {error && (
            <div className="dsh-operation-issue" role="alert">
              <strong>{t('installationIncomplete')}</strong>
              <span>{error}</span>
            </div>
          )}
        </div>
        <div className="dialog-footer">
          <button className="secondary" type="button" disabled={busy} onClick={onClose}>
            {commonText('cancel')}
          </button>
          <button
            className="primary"
            type="submit"
            disabled={busy || !source.trim() || !canActivate}
          >
            {busy ? t('installing') : commonText('install')}
          </button>
        </div>
      </form>
    </Dialog>,
    document.body,
  );
}
