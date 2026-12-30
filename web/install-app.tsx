import styles from '../desktop/renderer/shared/components/confirmation-dialog.module.scss';
import { t as commonText } from '../desktop/renderer/shared/locales/common';
import { t } from './locales';
import { useState, useSyncExternalStore } from 'react';
import { Dialog } from '../desktop/renderer/shared/components/dialog';
import { Icon } from '../desktop/renderer/shared/icons/web';
import type { InstallController } from './install';

export function InstallApp({
  controller,
  townAvailable,
}: {
  controller: InstallController;
  townAvailable: boolean;
}) {
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [guide, setGuide] = useState(false);
  const [notice, setNotice] = useState('');
  const ios = controller.platform === 'ios';
  const mobile = ios || controller.platform === 'android';
  const title = mobile ? t('addToHomeScreen') : t('installDesktopApp');
  const install = async () => {
    setNotice('');
    const result = await controller.install();
    if (result === 'guide') setGuide(true);
    if (result === 'dismissed') setNotice(t('installationCanceledYouCanTryAgain'));
    if (result === 'accepted') setNotice(t('installConfirmed'));
  };
  const steps = ios
    ? [t('openThisPageInSafari'), t('openTheShareMenuAndChoose'), t('openAsWebApp')]
    : controller.platform === 'mac-safari'
      ? [t('addToDock'), t('confirmTheNameIsBeingsTown')]
      : controller.platform === 'android'
        ? [t('openThisPageInABrowser'), t('installFromMenu'), t('confirmTheNameToFinish')]
        : [t('openInChromeOrEdge'), t('installFromAddressBar'), t('installedHint')];
  return (
    <>
      <section className="settings-group general-settings-group">
        <h3>{t('quickAccess')}</h3>
        <div className="settings-section-card">
          {state.installed ? (
            <div className="settings-item">
              <span className="settings-item-copy">
                <strong className="settings-item-label">{t('installedOnThisDevice')}</strong>
                <small>{t('installedLocation')}</small>
              </span>
            </div>
          ) : (
            <button
              className="settings-page-link"
              onClick={() => void install()}
              disabled={state.busy}
            >
              <span className="ios-row-copy">
                <strong>{title}</strong>
                <small>
                  {state.busy
                    ? t('confirmInYourBrowser')
                    : t(townAvailable ? 'quickAccessHint' : 'quickChatHint')}
                </small>
              </span>
              <Icon name="chevron" size={16} />
            </button>
          )}
        </div>
      </section>
      {notice && !state.installed && (
        <p className="web-install-notice" role="status">
          {notice}
        </p>
      )}
      <Dialog
        open={guide && !state.installed}
        onClose={() => setGuide(false)}
        id="web-install"
        className={styles.dialog}
        aria-labelledby="web-install-title"
        dismissOnBackdrop
      >
        <div className="web-install-heading">
          <h2 id="web-install-title">{title}</h2>
          <button
            className="close"
            aria-label={t('closeInstallationInstructions')}
            onClick={() => setGuide(false)}
          />
        </div>
        <div>
          <div className="web-install-preview">
            <img
              src="./icons/app-192.png"
              srcSet="./icons/app-64.png 1x, ./icons/app-96.png 1.5x, ./icons/app-128.png 2x, ./icons/app-192.png 3x, ./icons/app-256.png 4x"
              alt={t('beingsTownAppIcon')}
            />
            <div>
              <strong>{commonText('beingBrand')}</strong>
              <p>{t(townAvailable ? 'keepYourChatsAndTownNearby' : 'quickChatHint')}</p>
            </div>
          </div>
          {!controller.secure && (
            <p className="web-install-notice">{t('openThisPageOverHttpsBefore')}</p>
          )}
          <ol className="web-install-steps">
            {steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className="field-help">
            {ios ? t('cantFindItCheckEditActions') : t('ifYouCantFindTheInstall')}
          </p>
          <p className="field-help">
            {t(townAvailable ? 'standaloneConnectionHint' : 'standaloneChatHint')}
          </p>
        </div>
        <div className={styles.actions}>
          <button className={styles.primary} onClick={() => setGuide(false)}>
            {t('ok')}
          </button>
        </div>
      </Dialog>
    </>
  );
}
