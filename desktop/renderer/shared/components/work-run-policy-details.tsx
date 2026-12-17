import { runPolicyLabel, type WorkRunPolicy } from '../../../shared/work/executor';
import { t } from '../locales/common';
import styles from './work-run-policy-details.module.scss';

export function WorkRunPolicyDetails({ policy }: { policy: WorkRunPolicy }) {
  return (
    <details className={styles.policy}>
      <summary>{t('permissionDetails')}</summary>
      <div>{runPolicyLabel(policy)}</div>
    </details>
  );
}
