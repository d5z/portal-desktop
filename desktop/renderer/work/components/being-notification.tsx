import { t } from '../../locales/work';
import type { WorkResult } from '../../../shared/work/domain';
import styles from '../work.module.scss';

export function BeingReceipt({
  state,
  latest,
}: {
  state: NonNullable<WorkResult['portalCallback']>;
  latest?: boolean;
}) {
  const label = {
    pending: t('pendingDelivery'),
    sent: t('receiptDelivered'),
    failed: t('sendFailed'),
    suppressed: t('notSent'),
    unconfirmed: t('unconfirmed'),
    retrying: t('awaitingRetry'),
    waiting_review: t('waitingForReview'),
  }[state];
  return (
    <span>
      {latest ? t('latestBeingReceipt') : t('portalReceiptPrefix')} {label}
    </span>
  );
}

export function BeingNotification({
  enabled = true,
  disabled,
  onChange,
}: {
  enabled?: boolean;
  disabled?: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <label className={styles.orchestrationToggle} title={t('notifyBeingHint')}>
      <input
        type="checkbox"
        aria-description={t('notifyBeingHint')}
        checked={enabled}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {t('notifyBeing')}
    </label>
  );
}
