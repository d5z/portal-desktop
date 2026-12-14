import { t } from './locales';
import { useState, useSyncExternalStore } from 'react';
import { Dialog } from '../desktop/renderer/shared/components/dialog';
import { Icon } from '../desktop/renderer/shared/icons/web';
import type { InstallController } from './install';

export function InstallApp({ controller }: { controller: InstallController }) {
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
      <div className="ios-section-heading">
        <h2>{t('quickAccess')}</h2>
      </div>
      <div className="ios-group">
        <button
          className="ios-list-row"
          onClick={() => void install()}
          disabled={state.installed || state.busy}
        >
          <span className="ios-icon-tile">
            <Icon name="install" />
          </span>
          <span className="ios-row-copy">
            <strong>{state.installed ? t('installedOnThisDevice') : title}</strong>
            <small>
              {state.installed
                ? t('installedLocation')
                : state.busy
                  ? t('confirmInYourBrowser')
                  : t('quickAccessHint')}
            </small>
          </span>
          {state.installed ? (
            <span className="ios-row-value">{t('installed')}</span>
          ) : (
            <Icon name="chevron" size={16} />
          )}
        </button>
      </div>
      {notice && !state.installed && (
        <p className="web-install-notice" role="status">
          {notice}
        </p>
      )}
      <Dialog
        open={guide && !state.installed}
        onClose={() => setGuide(false)}
        id="web-install"
        aria-labelledby="web-install-title"
        dismissOnBackdrop
      >
        <div className="dialog-heading">
          <h2 id="web-install-title">{title}</h2>
          <button
            className="close"
            aria-label={t('closeInstallationInstructions')}
            onClick={() => setGuide(false)}
          />
        </div>
        <div className="dialog-body">
          <div className="web-install-preview">
            <img src="./icons/app-192.png" alt={t('beingsTownAppIcon')} />
            <div>
              <strong>Beings Town</strong>
              <p>{t('keepYourChatsAndTownNearby')}</p>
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
          <p className="field-help">{t('standaloneConnectionHint')}</p>
        </div>
        <div className="dialog-footer">
          <button className="primary" onClick={() => setGuide(false)}>
            {t('ok')}
          </button>
        </div>
      </Dialog>
    </>
  );
}
