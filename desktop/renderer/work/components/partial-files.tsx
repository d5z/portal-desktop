import { t } from '../../../shared/locales/work';
import type { WorkDeliveryFile } from '../../../shared/work/domain';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import styles from '../work.module.scss';

export function PartialFiles({ files }: { files?: WorkDeliveryFile[] }) {
  if (!files?.length) return null;
  return (
    <ul className={styles.deliveryFiles} aria-label={t('partialFiles')}>
      {files.map((file) => (
        <li key={file.source}>
          <WorkArtifactFile file={file} historical />
        </li>
      ))}
    </ul>
  );
}
