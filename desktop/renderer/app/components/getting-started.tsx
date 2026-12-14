import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import type { AppModel } from '../models/app';
import { Dialog } from '../../shared/components/dialog';
import { PortalStatus, portalStatus } from '../../portal/status';
import styles from './getting-started.module.scss';

export function GettingStarted({ app, onClose }: { app: AppModel; onClose(): void }) {
  return (
    <Dialog open onClose={onClose} aria-labelledby="getting-started-title" className={styles.guide}>
      <div className="dialog-heading">
        <h2 id="getting-started-title">{t('gettingStarted')}</h2>
        <button type="button" className="close" aria-label={t('closeGuide')} onClick={onClose} />
      </div>
      <div className={`dialog-body ${styles.body}`}>
        <p>{t('connectYourBeingThenAddLocal')}</p>
        <section>
          <h3>{t('label1SignInToYourBeing')}</h3>
          <p>{t('guideSignInHint')}</p>
          <div className={styles.actions}>
            {!app.homeState?.authenticated && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  void app.homeAction('login');
                }}
              >
                {t('signIn')}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onClose();
                app.openModelSettings();
              }}
            >
              {commonText('modelSettings')}
            </button>
          </div>
        </section>
        <section>
          <h3>{t('guideComputerHeading')}</h3>
          <p>{t('portalLetsBeingUseThisComputer')}</p>
          <p className={styles.status}>
            {t('localPortal')}
            <PortalStatus status={portalStatus(app.snapshot)} />
          </p>
          <p>{t('keepThisComputerAwakeAndOnline')}</p>
          <button
            type="button"
            onClick={() => {
              onClose();
              app.openPortalSettings();
            }}
          >
            {t('checkLocalConnection')}
          </button>
        </section>
        <section>
          <h3>{t('label3ConnectAppsSuchAsFeishu')}</h3>
          <p>{t('guideAppsHint')}</p>
          <button
            type="button"
            onClick={() => {
              onClose();
              app.openAppSettings();
            }}
          >
            {t('manageAppConnections')}
          </button>
        </section>
        <section>
          <h3>{t('ifATaskStalls')}</h3>
          <p>{t('guideTaskStatus')}</p>
          <p>{t('guideDeviceSwitch')}</p>
          <button
            type="button"
            onClick={() => {
              onClose();
              app.openDiagnostics();
            }}
          >
            {t('connectionDiagnostics')}
          </button>
        </section>
      </div>
    </Dialog>
  );
}
