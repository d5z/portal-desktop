import { createPortal } from 'react-dom';
import { useConfirmation } from '../desktop/renderer/shared/components/confirmation-dialog';
import { t as common } from '../desktop/renderer/shared/locales/common';
import { t as home } from '../desktop/renderer/locales/home';
import { t as app } from '../desktop/renderer/locales/app';
import { t as privacy } from '../desktop/renderer/locales/privacy';
import { t } from './locales';

export function useWebConfirmation() {
  const { confirm, dialog } = useConfirmation();
  function ask(action: 'stop' | 'reset' | 'signOut') {
    const [title, message, label] = {
      stop: [t('stopComputerTitle'), home('stopComputerConfirm'), t('stopComputerButton')],
      reset: [t('clearBrowserTitle'), t('clearBrowserMessage'), privacy('reset')],
      signOut: [t('signOutTitle'), home('signOutConfirm'), app('signOut')],
    }[action];
    return confirm({ title, message, buttons: [common('cancel'), label] });
  }
  return { ask, dialog: dialog && createPortal(dialog, document.body) };
}
