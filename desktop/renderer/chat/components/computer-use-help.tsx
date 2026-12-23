import { useId } from 'react';
import { Dialog } from '../../shared/components/dialog';
import { ComposerMenuIcon } from '../../shared/icons/composer-menu';
import { t } from '../../locales/chat-runtime';
import { t as commonText } from '../../shared/locales/common';
import styles from './computer-use-help.module.scss';

export function ComputerUseHelp({ onClose }: { onClose: () => void }) {
  const title = useId();
  return (
    <Dialog open onClose={onClose} aria-labelledby={title} className={styles.dialog}>
      <h2 id={title}>
        <ComposerMenuIcon kind="computer-use" />
        {t('computerUse')}
      </h2>
      <p>{t('computerUseHelpRequest')}</p>
      <p className={styles.example}>
        <code>{t('computerUseHelpExample')}</code>
      </p>
      <p>{t('computerUseHelpDelegate')}</p>
      <p>{t('computerUseHelpPreview')}</p>
      <p className={styles.privacy}>{t('computerUseHelpApproval')}</p>
      <button type="button" onClick={onClose}>
        {commonText('close')}
      </button>
    </Dialog>
  );
}
